// "Combinar reportes similares" (Waze options in the left sidebar, on by default): Waze often has several
// reports of the same incident, one per driver. Waze's own app shows them as one, and this file does the same
// in the browser, without touching the shared list on the server.
//
// Accidents and stopped vehicles (the shared tracked events) join one group when they are:
//   - the same kind (accident with accident, stopped vehicle with stopped vehicle),
//   - within 200 m of a report already in the group (any street: a corner is reported under either street), or
//     within 500 m of it on a similar street (same name after removing "Av.", "Bv."…, one inside the other, or
//     one blank). Drivers going the other way mark the report on the other carriageway and often far from the
//     spot, so the driver heading is not used.
//   - Where an operator corrected the point ("Reubicar", `validatedCoordinates`) that point counts too, so later
//     reports near the true place join the same incident.
// A group shows as its earliest report (its start time is the first report's), with "N reportes" on the pin,
// in the drawer and in the popup. Marking it "Visto" / "No ubicable" marks every report of the group.
//
// Keep-alive: a group is remembered for 45 minutes after its last report leaves the feed. Waze drops and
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

const CLOSE_RADIUS_METERS: number = 200;
const SAME_STREET_RADIUS_METERS: number = 500;
const GROUP_GRACE_MILLISECONDS: number = 45 * 60 * 1000;
const TRAFFIC_LIGHT_RADIUS_METERS: number = 60;

// One remembered group: its kind and street (of the report that created it), and every report that
// has been part of it with where it was.
interface RememberedGroup {
  kind: TrackedEvent["kind"];
  // The report that created the group: the only one announced.
  creatorIdentifier: string;
  street: string;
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

function groupOf(identifier: string): RememberedGroup | undefined {
  return rememberedGroups.find((group: RememberedGroup) => group.members.has(identifier));
}

// The remembered group a new report belongs to, if any.
function matchingGroup(trackedEvent: TrackedEvent, now: number): RememberedGroup | undefined {
  return rememberedGroups.find((group: RememberedGroup) => {
    if (now - group.lastSeenAt > GROUP_GRACE_MILLISECONDS || group.kind !== trackedEvent.kind) return false;
    const nearestMeters: number = Math.min(...[...group.members.values()].map((coordinates) => distanceMeters(coordinates, trackedEvent.coordinates)));
    return nearestMeters <= CLOSE_RADIUS_METERS || (nearestMeters <= SAME_STREET_RADIUS_METERS && areStreetsSimilar(group.street, trackedEvent.street));
  });
}

// Puts a report in its group, creating one when nothing matches. Returns whether it joined an existing group
// (false when it created one, also when it had already been placed as the creator by `groupEvents`).
function placeInGroup(trackedEvent: TrackedEvent, now: number): boolean {
  const knownGroup: RememberedGroup | undefined = groupOf(trackedEvent.identifier);
  if (knownGroup) {
    // A corrected point moves the member, so the group follows the operator's correction.
    knownGroup.members.set(trackedEvent.identifier, trackedEvent.coordinates);
    return knownGroup.creatorIdentifier !== trackedEvent.identifier;
  }
  const group: RememberedGroup | undefined = matchingGroup(trackedEvent, now);
  if (group) {
    group.members.set(trackedEvent.identifier, trackedEvent.coordinates);
    group.lastSeenAt = now;
    return true;
  }
  rememberedGroups.push({ kind: trackedEvent.kind, creatorIdentifier: trackedEvent.identifier, street: trackedEvent.street, members: new Map([[trackedEvent.identifier, trackedEvent.coordinates]]), lastSeenAt: now });
  return false;
}

// Called by App for each new event before announcing it: true when it is one more report of a group that
// already exists (or existed less than 45 minutes ago), so it is not announced again.
export function joinsExistingGroup(trackedEvent: TrackedEvent, now: number = Date.now()): boolean {
  return placeInGroup(trackedEvent, now);
}

export interface GroupedEvents {
  // One event per group: the earliest report, with `memberIdentifiers` and the group's reviews, viewers and
  // comments. Without grouping, every event as it is.
  events: TrackedEvent[];
  // Reports drawn through another one of their group (their own pins are hidden).
  hiddenIdentifiers: Set<string>;
}

// An event drawn where the operator corrected it, when someone did.
function atValidatedPoint(trackedEvent: TrackedEvent): TrackedEvent {
  return trackedEvent.validatedCoordinates ? { ...trackedEvent, coordinates: trackedEvent.validatedCoordinates } : trackedEvent;
}

// Groups the active events. `recentEnded` are events that already left the Waze feed but are still kept by the
// backend: they are not shown, only remembered, so a report that Waze sends again with a new identifier (or a
// reload of the page) still finds its incident and keeps the operator's corrected point.
export function groupEvents(activeEvents: TrackedEvent[], isCombining: boolean, recentEnded: TrackedEvent[] = [], now: number = Date.now()): GroupedEvents {
  const trackedEvents: TrackedEvent[] = activeEvents.map(atValidatedPoint);
  const endedEvents: TrackedEvent[] = recentEnded.map(atValidatedPoint);
  const byStart = (first: TrackedEvent, second: TrackedEvent): number => (first.publishedAt || first.firstSeenAt) - (second.publishedAt || second.firstSeenAt);
  // Known reports first, then new ones by start time, so a group's earliest report creates it. Ended reports
  // are placed first (as of when they were last seen) so the groups they started exist before the live ones arrive.
  const ordered: TrackedEvent[] = [...trackedEvents].sort(byStart);
  [...endedEvents].sort(byStart).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, trackedEvent.lastSeenAt));
  ordered.filter((trackedEvent: TrackedEvent) => groupOf(trackedEvent.identifier)).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, now));
  ordered.filter((trackedEvent: TrackedEvent) => !groupOf(trackedEvent.identifier)).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, now));

  // Groups with a report on screen stay alive; groups gone for more than 45 minutes are forgotten.
  const presentIdentifiers: Set<string> = new Set(trackedEvents.map((trackedEvent: TrackedEvent) => trackedEvent.identifier));
  rememberedGroups.forEach((group: RememberedGroup) => {
    if ([...group.members.keys()].some((identifier: string) => presentIdentifiers.has(identifier))) group.lastSeenAt = now;
  });
  for (let index: number = rememberedGroups.length - 1; index >= 0; index -= 1) {
    if (now - rememberedGroups[index].lastSeenAt > GROUP_GRACE_MILLISECONDS) rememberedGroups.splice(index, 1);
  }

  if (!isCombining) return { events: trackedEvents, hiddenIdentifiers: new Set() };

  const correctedByIdentifier: Map<string, TrackedEvent> = new Map([...endedEvents, ...trackedEvents].filter((trackedEvent: TrackedEvent) => trackedEvent.validatedCoordinates).map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent]));
  const hiddenIdentifiers: Set<string> = new Set();
  const events: TrackedEvent[] = [];
  const handled: Set<string> = new Set();
  ordered.forEach((trackedEvent: TrackedEvent) => {
    if (handled.has(trackedEvent.identifier)) return;
    const group: RememberedGroup | undefined = groupOf(trackedEvent.identifier);
    const members: TrackedEvent[] = group ? ordered.filter((candidate: TrackedEvent) => group.members.has(candidate.identifier)) : [trackedEvent];
    members.forEach((member: TrackedEvent) => handled.add(member.identifier));
    // The newest correction made by anyone on any report of the group, ended ones included, places the whole incident.
    const corrected: TrackedEvent | undefined = [...correctedByIdentifier.values()]
      .filter((candidate: TrackedEvent) => group?.members.has(candidate.identifier) || candidate.identifier === trackedEvent.identifier)
      .sort((first: TrackedEvent, second: TrackedEvent) => (second.validatedAt ?? 0) - (first.validatedAt ?? 0))[0];
    const correction = corrected ? { coordinates: corrected.coordinates, validatedCoordinates: corrected.validatedCoordinates, validatedBy: corrected.validatedBy, validatedAt: corrected.validatedAt } : {};
    if (members.length === 1) {
      events.push({ ...trackedEvent, ...correction });
      return;
    }
    // `ordered` is by start time, so the first member is the earliest report.
    const leader: TrackedEvent = members[0];
    members.slice(1).forEach((member: TrackedEvent) => hiddenIdentifiers.add(member.identifier));
    const reviewed: TrackedEvent | undefined = members.find((member: TrackedEvent) => member.review);
    const viewers = members.flatMap((member: TrackedEvent) => member.viewers ?? []);
    events.push({
      ...leader,
      ...correction,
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
