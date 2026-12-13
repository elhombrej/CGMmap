// "Combinar reportes similares" (Waze options in the left sidebar, on by default): Waze often has several
// reports of the same incident, one per driver. Waze's own app shows them as one, and this file does the same
// in the browser, without touching the shared list on the server.
//
// Accidents and stopped vehicles (the shared tracked events) join one group when they are:
//   - the same kind (accident with accident, stopped vehicle with stopped vehicle),
//   - within 150 m of a report already in the group,
//   - on a similar street (same name after removing "Av.", "Bv."…, one inside the other, or one blank),
//   - going a similar way (driver headings at most 60° apart, or one unknown).
// A group shows as its earliest report (its start time is the first report's), with "N reportes" on the pin,
// in the drawer and in the popup. Marking it "Visto" / "No ubicable" marks every report of the group.
//
// Keep-alive: a group is remembered for 10 minutes after its last report leaves the feed. Waze drops and
// re-sends reports all the time (a driver says "ya no está", another reports it again a minute later with a new
// identifier); a new report that matches a remembered group joins it instead of being announced as new, so
// toasts, sound and notices only come when a group is created (see `joinsExistingGroup` in App.tsx).
//
// Waze traffic-light faults (not tracked events) are merged by `mergeTrafficLightFaults`: reports within 60 m of
// each other become one pin, the earliest, with the count.
//
// The memory lives in this module, one per browser tab; a reload starts it empty, and useSharedState does not
// announce the events already in the list on the first load, so nothing is announced twice.

import type { TrackedEvent, WazeAlertFeature } from "../../shared/types";
import { distanceMeters } from "../map/geometry";
import { wazeAlertKind } from "./wazeKinds";

const GROUP_RADIUS_METERS: number = 150;
const MAXIMUM_HEADING_DIFFERENCE_DEGREES: number = 60;
const GROUP_GRACE_MILLISECONDS: number = 10 * 60 * 1000;
const TRAFFIC_LIGHT_RADIUS_METERS: number = 60;

// One remembered group: its kind, street and heading (of the report that created it), and every report that
// has been part of it with where it was.
interface RememberedGroup {
  kind: TrackedEvent["kind"];
  // The report that created the group: the only one announced.
  creatorIdentifier: string;
  street: string;
  heading: number | null;
  members: Map<string, TrackedEvent["coordinates"]>;
  lastSeenAt: number;
}

const rememberedGroups: RememberedGroup[] = [];

// "Av. 18 de Julio" -> "18 de julio", so the same street written two ways matches.
function normalizeStreet(street: string): string {
  return street
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(avenida|av|bulevar|bv|bvar|blvr|rambla|calle|camino|cno|ruta|gral|general|dr|ing)\b\.?/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function areStreetsSimilar(first: string, second: string): boolean {
  const firstName: string = normalizeStreet(first);
  const secondName: string = normalizeStreet(second);
  if (!firstName || !secondName) return true;
  return firstName === secondName || firstName.includes(secondName) || secondName.includes(firstName);
}

function areHeadingsSimilar(first: number | null, second: number | null): boolean {
  if (first === null || second === null) return true;
  const difference: number = Math.abs(first - second) % 360;
  return Math.min(difference, 360 - difference) <= MAXIMUM_HEADING_DIFFERENCE_DEGREES;
}

function groupOf(identifier: string): RememberedGroup | undefined {
  return rememberedGroups.find((group: RememberedGroup) => group.members.has(identifier));
}

// The remembered group a new report belongs to, if any.
function matchingGroup(trackedEvent: TrackedEvent, heading: number | null, now: number): RememberedGroup | undefined {
  return rememberedGroups.find(
    (group: RememberedGroup) =>
      now - group.lastSeenAt <= GROUP_GRACE_MILLISECONDS &&
      group.kind === trackedEvent.kind &&
      areStreetsSimilar(group.street, trackedEvent.street) &&
      areHeadingsSimilar(group.heading, heading) &&
      [...group.members.values()].some((coordinates) => distanceMeters(coordinates, trackedEvent.coordinates) <= GROUP_RADIUS_METERS),
  );
}

// Puts a report in its group, creating one when nothing matches. Returns whether it joined an existing group
// (false when it created one, also when it had already been placed as the creator by `groupEvents`).
function placeInGroup(trackedEvent: TrackedEvent, heading: number | null, now: number): boolean {
  const knownGroup: RememberedGroup | undefined = groupOf(trackedEvent.identifier);
  if (knownGroup) return knownGroup.creatorIdentifier !== trackedEvent.identifier;
  const group: RememberedGroup | undefined = matchingGroup(trackedEvent, heading, now);
  if (group) {
    group.members.set(trackedEvent.identifier, trackedEvent.coordinates);
    group.lastSeenAt = now;
    return true;
  }
  rememberedGroups.push({ kind: trackedEvent.kind, creatorIdentifier: trackedEvent.identifier, street: trackedEvent.street, heading, members: new Map([[trackedEvent.identifier, trackedEvent.coordinates]]), lastSeenAt: now });
  return false;
}

// Called by App for each new event before announcing it: true when it is one more report of a group that
// already exists (or existed less than 10 minutes ago), so it is not announced again.
export function joinsExistingGroup(trackedEvent: TrackedEvent, heading: number | null, now: number = Date.now()): boolean {
  return placeInGroup(trackedEvent, heading, now);
}

export interface GroupedEvents {
  // One event per group: the earliest report, with `memberIdentifiers` and the group's reviews, viewers and
  // comments. Without grouping, every event as it is.
  events: TrackedEvent[];
  // Reports drawn through another one of their group (their own pins are hidden).
  hiddenIdentifiers: Set<string>;
}

// Groups the active events. `headingOf` gives the driver heading of a report from the Waze feed.
export function groupEvents(trackedEvents: TrackedEvent[], headingOf: (identifier: string) => number | null, isCombining: boolean, now: number = Date.now()): GroupedEvents {
  // Known reports first, then new ones by start time, so a group's earliest report creates it.
  const ordered: TrackedEvent[] = [...trackedEvents].sort((first: TrackedEvent, second: TrackedEvent) => (first.publishedAt || first.firstSeenAt) - (second.publishedAt || second.firstSeenAt));
  ordered.filter((trackedEvent: TrackedEvent) => groupOf(trackedEvent.identifier)).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, headingOf(trackedEvent.identifier), now));
  ordered.filter((trackedEvent: TrackedEvent) => !groupOf(trackedEvent.identifier)).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, headingOf(trackedEvent.identifier), now));

  // Groups with a report on screen stay alive; groups gone for more than 10 minutes are forgotten.
  const presentIdentifiers: Set<string> = new Set(trackedEvents.map((trackedEvent: TrackedEvent) => trackedEvent.identifier));
  rememberedGroups.forEach((group: RememberedGroup) => {
    if ([...group.members.keys()].some((identifier: string) => presentIdentifiers.has(identifier))) group.lastSeenAt = now;
  });
  for (let index: number = rememberedGroups.length - 1; index >= 0; index -= 1) {
    if (now - rememberedGroups[index].lastSeenAt > GROUP_GRACE_MILLISECONDS) rememberedGroups.splice(index, 1);
  }

  if (!isCombining) return { events: trackedEvents, hiddenIdentifiers: new Set() };

  const hiddenIdentifiers: Set<string> = new Set();
  const events: TrackedEvent[] = [];
  const handled: Set<string> = new Set();
  ordered.forEach((trackedEvent: TrackedEvent) => {
    if (handled.has(trackedEvent.identifier)) return;
    const group: RememberedGroup | undefined = groupOf(trackedEvent.identifier);
    const members: TrackedEvent[] = group ? ordered.filter((candidate: TrackedEvent) => group.members.has(candidate.identifier)) : [trackedEvent];
    members.forEach((member: TrackedEvent) => handled.add(member.identifier));
    if (members.length === 1) {
      events.push(trackedEvent);
      return;
    }
    // `ordered` is by start time, so the first member is the earliest report.
    const leader: TrackedEvent = members[0];
    members.slice(1).forEach((member: TrackedEvent) => hiddenIdentifiers.add(member.identifier));
    const reviewed: TrackedEvent | undefined = members.find((member: TrackedEvent) => member.review);
    const viewers = members.flatMap((member: TrackedEvent) => member.viewers ?? []);
    events.push({
      ...leader,
      memberIdentifiers: members.map((member: TrackedEvent) => member.identifier),
      review: leader.review ?? reviewed?.review ?? null,
      viewers: viewers.filter((viewer, index: number) => viewers.findIndex((other) => other.userName === viewer.userName) === index),
      comments: members.flatMap((member: TrackedEvent) => member.comments ?? []).sort((first, second) => first.createdAt - second.createdAt),
    });
  });
  return { events, hiddenIdentifiers };
}

// Every report a shown event stands for (itself alone when it is not a group).
export function memberIdentifiersOf(trackedEvent: TrackedEvent | undefined, identifier: string): string[] {
  return trackedEvent?.memberIdentifiers?.length ? trackedEvent.memberIdentifiers : [identifier];
}

// Waze traffic-light faults within 60 m of each other become one pin: the earliest, with the count.
export function mergeTrafficLightFaults(alerts: WazeAlertFeature[]): WazeAlertFeature[] {
  const faults: WazeAlertFeature[] = alerts
    .filter((alert: WazeAlertFeature) => !alert.priorityKind && wazeAlertKind(alert) === "trafficLight")
    .sort((first: WazeAlertFeature, second: WazeAlertFeature) => first.publishedAt - second.publishedAt);
  const leaders: WazeAlertFeature[] = [];
  const countByLeader: Map<string, number> = new Map();
  const merged: Set<string> = new Set();
  faults.forEach((fault: WazeAlertFeature) => {
    const leader: WazeAlertFeature | undefined = leaders.find((candidate: WazeAlertFeature) => distanceMeters(candidate.coordinates, fault.coordinates) <= TRAFFIC_LIGHT_RADIUS_METERS);
    if (!leader) {
      leaders.push(fault);
      countByLeader.set(fault.identifier, 1);
      return;
    }
    merged.add(fault.identifier);
    countByLeader.set(leader.identifier, (countByLeader.get(leader.identifier) ?? 1) + 1);
  });
  return alerts
    .filter((alert: WazeAlertFeature) => !merged.has(alert.identifier))
    .map((alert: WazeAlertFeature) => ((countByLeader.get(alert.identifier) ?? 1) > 1 ? { ...alert, reportCount: countByLeader.get(alert.identifier) } : alert));
}
