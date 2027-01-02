// "Combinar reportes similares" (Waze options in the left sidebar, on by default): Waze often has several
// reports of the same incident, one per driver. Waze's own app shows them as one, and this file does the same
// in the browser, without touching the shared list on the server.
//
// Accidents and stopped vehicles (the shared tracked events) join one group when they are:
//   - the same kind (accident with accident, stopped vehicle with stopped vehicle),
//   - within 200 m of a report already in the group (any street: a corner is reported under either street), or
//     within 500 m of it on a similar street as that report (same name after removing "Av.", "Bv."…, one inside the other, or
//     one blank). Drivers going the other way mark the report on the other carriageway and often far from the
//     spot, so the driver heading is not used.
//   - Where an operator corrected the point ("Reubicar", `validatedCoordinates`) that point counts too, so later
//     reports near the true place join the same incident.
// A group shows as its earliest report (its start time is the first report's), with "N reportes" on the pin,
// in the drawer and in the popup. Marking it "Visto" / "No ubicable" marks every report of the group.
//
// Keep-alive: Waze drops and re-sends reports all the time (a driver says "ya no está", another reports it again a
// minute later with a new identifier). A new report that matches a group whose last report left the feed less than 10
// minutes ago joins it instead of being announced as new, so toasts, sound and notices only come when a group is created
// (`selectNewIncidents`, called by App.tsx). After that, or once an operator marked it as gone, the incident is
// over: the next report there is a new one, announced and without the old marks. The same identifier sent again is always
// the same incident, and groups are remembered for 3 hours for that.
// It also keeps what operators did on the reports that ended (review, comments, who opened it, read in the drawer).
//
// Waze traffic-light faults (not tracked events) are merged by `mergeTrafficLightFaults`: reports within 60 m of
// each other become one pin, the earliest, with the count.
//
// The memory lives in this module, one per browser tab; a reload rebuilds it from the ended events the backend
// still keeps, and useSharedState does not announce the events already in the list on the first load, so nothing is announced twice.

import type { TrackedEvent, WazeAlertFeature } from "../../shared/types";
import { distanceMeters } from "../map/geometry";
import { wazeAlertKind } from "./wazeKinds";

const CLOSE_RADIUS_METERS: number = 200;
const SAME_STREET_RADIUS_METERS: number = 500;
// How long an incident is remembered after its last report left the feed. The backend must keep ended events at least
// this long (EVENT_RETENTION_MS in apps-script/SharedEvents.gs), or a reload of the page forgets them sooner.
const GROUP_GRACE_MILLISECONDS: number = 3 * 60 * 60 * 1000;
// A new report this long after the last one left the feed is another incident (also in src/dayReport/reportContent.ts).
export const INCIDENT_GAP_MILLISECONDS: number = 10 * 60 * 1000;
// No report joins a group farther than this from the report that created it.
const MAXIMUM_SPREAD_METERS: number = 1000;
const TRAFFIC_LIGHT_RADIUS_METERS: number = 60;

// One report as the group remembers it: where it was and on which street.
interface RememberedReport {
  coordinates: TrackedEvent["coordinates"];
  street: string;
}

// One remembered group: its kind and every report that has been part of it, the one that created it first.
interface RememberedGroup {
  kind: TrackedEvent["kind"];
  members: Map<string, RememberedReport>;
  lastSeenAt: number;
  // When an operator marked it as gone ("Retirado"); no report from after that joins it.
  solvedAt: number | null;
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

// Also used by the notices of slow traffic (src/waze/useSlowTrafficNotices.ts).
export function areStreetsSimilar(first: string, second: string): boolean {
  const firstName: string = normalizeStreet(first);
  const secondName: string = normalizeStreet(second);
  if (!firstName || !secondName) return true;
  return firstName === secondName || firstName.includes(secondName) || secondName.includes(firstName);
}

// Whether two reports of the same kind are taken for the same incident. Also used to give an incident that comes back
// its recordings (src/busCameras/incidentRecordingStore.ts).
export function isSamePlace(first: RememberedReport, second: RememberedReport): boolean {
  const meters: number = distanceMeters(first.coordinates, second.coordinates);
  return meters <= CLOSE_RADIUS_METERS || (meters <= SAME_STREET_RADIUS_METERS && areStreetsSimilar(first.street, second.street));
}

function groupOf(identifier: string): RememberedGroup | undefined {
  return rememberedGroups.find((group: RememberedGroup) => group.members.has(identifier));
}

// The remembered group a new report belongs to, if any. Each member is compared with its own street, because the
// reports of a corner are on either street. The report must also be near the first one, so a chain of reports
// along an avenue does not grow without end.
function matchingGroup(trackedEvent: TrackedEvent, startedAt: number): RememberedGroup | undefined {
  return rememberedGroups.find((group: RememberedGroup) => {
    if (startedAt - group.lastSeenAt > INCIDENT_GAP_MILLISECONDS || (group.solvedAt !== null && startedAt > group.solvedAt) || group.kind !== trackedEvent.kind) return false;
    const members: RememberedReport[] = [...group.members.values()];
    if (distanceMeters(members[0].coordinates, trackedEvent.coordinates) > MAXIMUM_SPREAD_METERS) return false;
    return members.some((member: RememberedReport) => isSamePlace(member, trackedEvent));
  });
}

// A report whose kind an operator changed (src/waze/incidentKind.ts) looks for its group again, among those of its new kind.
function leaveGroupOfOtherKind(trackedEvent: TrackedEvent): void {
  const group: RememberedGroup | undefined = groupOf(trackedEvent.identifier);
  if (!group || group.kind === trackedEvent.kind) return;
  group.members.delete(trackedEvent.identifier);
  if (group.members.size === 0) rememberedGroups.splice(rememberedGroups.indexOf(group), 1);
}

// Puts a report in its group, creating one when nothing matches. `seenAt` is when Waze last had it: now for an
// active report, its `lastSeenAt` for an ended one. A group's own time never goes back. Returns whether the
// incident was already remembered.
function placeInGroup(trackedEvent: TrackedEvent, seenAt: number): boolean {
  const report: RememberedReport = { coordinates: trackedEvent.coordinates, street: trackedEvent.street };
  const startedAt: number = Math.min(trackedEvent.firstSeenAt, seenAt);
  leaveGroupOfOtherKind(trackedEvent);
  const group: RememberedGroup | undefined = groupOf(trackedEvent.identifier) ?? matchingGroup(trackedEvent, startedAt);
  if (group) {
    // For a report already in the group this also follows a corrected point.
    group.members.set(trackedEvent.identifier, report);
    group.lastSeenAt = Math.max(group.lastSeenAt, seenAt);
    group.solvedAt = trackedEvent.solvedAt ?? null;
    return true;
  }
  rememberedGroups.push({ kind: trackedEvent.kind, members: new Map([[trackedEvent.identifier, report]]), lastSeenAt: seenAt, solvedAt: trackedEvent.solvedAt ?? null });
  return false;
}

function byStart(first: TrackedEvent, second: TrackedEvent): number {
  return (first.publishedAt || first.firstSeenAt) - (second.publishedAt || second.firstSeenAt);
}

// Brings the memory up to date with a list from the backend: ended reports first, so the groups they started
// exist before the live ones arrive, then the active ones already known, then the rest by start time.
function rememberEvents(activeEvents: TrackedEvent[], endedEvents: TrackedEvent[], now: number): void {
  const ordered: TrackedEvent[] = activeEvents.map(atValidatedPoint).sort(byStart);
  const isKnown = (trackedEvent: TrackedEvent): boolean => Boolean(groupOf(trackedEvent.identifier));
  endedEvents
    .filter((trackedEvent: TrackedEvent) => now - trackedEvent.lastSeenAt <= GROUP_GRACE_MILLISECONDS)
    .map(atValidatedPoint)
    .sort(byStart)
    .forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, trackedEvent.lastSeenAt));
  ordered.filter(isKnown).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, now));
  ordered.filter((trackedEvent: TrackedEvent) => !isKnown(trackedEvent)).forEach((trackedEvent: TrackedEvent) => placeInGroup(trackedEvent, now));
  for (let index: number = rememberedGroups.length - 1; index >= 0; index -= 1) {
    if (now - rememberedGroups[index].lastSeenAt > GROUP_GRACE_MILLISECONDS) rememberedGroups.splice(index, 1);
  }
}

// Called by App before announcing: the new events that start an incident, leaving out one more report of an
// incident already remembered. `otherEvents` is the rest of the same list; it is remembered first, because this
// runs before the screen is drawn and, after the tab was hidden (no polls), the memory is as old as that pause.
export function selectNewIncidents(newEvents: TrackedEvent[], otherEvents: TrackedEvent[], now: number = Date.now()): TrackedEvent[] {
  rememberEvents(
    otherEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.isActive),
    otherEvents.filter((trackedEvent: TrackedEvent) => !trackedEvent.isActive),
    now,
  );
  return [...newEvents].sort(byStart).filter((trackedEvent: TrackedEvent) => !placeInGroup(atValidatedPoint(trackedEvent), now));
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
  const ordered: TrackedEvent[] = [...trackedEvents].sort(byStart);
  rememberEvents(activeEvents, recentEnded, now);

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
    // `ordered` is by start time, so the first member is the earliest report still in the feed.
    const leader: TrackedEvent = members[0];
    members.slice(1).forEach((member: TrackedEvent) => hiddenIdentifiers.add(member.identifier));
    // What operators did on a report that already left the feed still counts: a re-sent report is the same incident.
    const incidentReports: TrackedEvent[] = [...members, ...endedEvents.filter((candidate: TrackedEvent) => group?.members.has(candidate.identifier))];
    const newestReview: TrackedEvent["review"] = incidentReports
      .flatMap((report: TrackedEvent) => (report.review ? [report.review] : []))
      .sort((first, second) => second.reviewedAt - first.reviewedAt)[0] ?? null;
    const newestPost: TrackedEvent | undefined = incidentReports
      .filter((report: TrackedEvent) => report.postedAt)
      .sort((first: TrackedEvent, second: TrackedEvent) => (second.postedAt ?? 0) - (first.postedAt ?? 0))[0];
    const viewers = incidentReports.flatMap((report: TrackedEvent) => report.viewers ?? []);
    events.push({
      ...leader,
      ...correction,
      memberIdentifiers: members.map((member: TrackedEvent) => member.identifier),
      incidentIdentifiers: group ? [...group.members.keys()] : [leader.identifier],
      review: newestReview,
      postedAt: newestPost?.postedAt,
      postedBy: newestPost?.postedBy,
      viewers: viewers.filter((viewer, index: number) => viewers.findIndex((other) => other.userName === viewer.userName) === index),
      comments: incidentReports.flatMap((report: TrackedEvent) => report.comments ?? []).sort((first, second) => first.createdAt - second.createdAt),
    });
  });
  return { events, hiddenIdentifiers };
}

// How long an incident that ended can still be opened in "Detalle", saying "Se retiró". The ones an operator marked are also
// on the map meanwhile, faded (App.tsx).
const ENDED_SHOWN_MILLISECONDS: number = 10 * 60 * 1000;

// The incidents that ended a short while ago, the last to end first. One of them with a report still in the feed is not
// over (it is in `activeEvents`), one with a new incident at the same place gives it the spot, and "No ubicable" ones are
// left out, as there was nothing there, unless an operator marked them as gone, which can be taken back.
export function selectEndedIncidents(endedEvents: TrackedEvent[], activeEvents: TrackedEvent[], now: number): TrackedEvent[] {
  const ongoing: Set<string> = new Set(activeEvents.flatMap((trackedEvent: TrackedEvent) => incidentIdentifiersOf(trackedEvent, trackedEvent.identifier)));
  const endOf = (trackedEvent: TrackedEvent): number => trackedEvent.endedAt ?? trackedEvent.lastSeenAt;
  const incidents: TrackedEvent[] = [];
  endedEvents
    .filter((trackedEvent: TrackedEvent) => !activeEvents.some((active: TrackedEvent) => active.kind === trackedEvent.kind && isSamePlace(active, trackedEvent)))
    .filter((trackedEvent: TrackedEvent) => !ongoing.has(trackedEvent.identifier) && now - endOf(trackedEvent) < ENDED_SHOWN_MILLISECONDS && (trackedEvent.review?.status !== "not_found" || Boolean(trackedEvent.solvedAt)))
    .map(atValidatedPoint)
    .sort((first: TrackedEvent, second: TrackedEvent) => endOf(second) - endOf(first))
    .forEach((trackedEvent: TrackedEvent) => {
      const known: TrackedEvent | undefined = incidents.find((incident: TrackedEvent) => incident.kind === trackedEvent.kind && isSamePlace(incident, trackedEvent));
      if (known) known.incidentIdentifiers!.push(trackedEvent.identifier);
      else incidents.push({ ...trackedEvent, incidentIdentifiers: [trackedEvent.identifier] });
    });
  return incidents;
}

// Every report a shown event stands for (itself alone when it is not a group).
export function memberIdentifiersOf(trackedEvent: TrackedEvent | undefined, identifier: string): string[] {
  return trackedEvent?.memberIdentifiers?.length ? trackedEvent.memberIdentifiers : [identifier];
}

// The same plus the reports of that incident that already left the feed.
export function incidentIdentifiersOf(trackedEvent: TrackedEvent | undefined, identifier: string): string[] {
  return trackedEvent?.incidentIdentifiers?.length ? trackedEvent.incidentIdentifiers : [identifier];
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
