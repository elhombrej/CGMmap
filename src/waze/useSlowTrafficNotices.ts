// "Avisar demoras" (Waze options of the left sidebar): notices of the congestion lines and the drivers' traffic reports
// of the Waze feed, for the levels chosen there (settings.slowTrafficLevels, only 4 by default). src/App.tsx passes what
// is inside the operator's area, only what runs close to a camera counts, and by default only on streets with buses
// (src/waze/useBusStreetNotices.ts). App announces the new notices, and hands the list to "Recientes" in
// src/components/AlertsDrawer.tsx.
//
// Waze cuts one queue in several lines, gives it new identifiers as it grows, and drivers report it on top. A street
// market or a fire closes several streets, and Waze sends each block on its own. So a demora is a whole incident, and
// something slow is part of it when:
//   - it touches it, whatever the street: blocks that share a corner are one closure, and a queue that turns the corner is
//     one queue, or
//   - it is on one of its streets, within 500 m of anywhere it has already been.
// It is remembered like an incident (src/waze/eventGroups.ts) until 3 hours after Waze last sent it with a chosen level, and
// announced once; if it moves, grows to another street, breaks in pieces, changes level or comes back in that time, its
// item of "Recientes" is updated in silence. The memory is kept in this browser and survives a reload.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude, WazeAlertFeature, WazeLineFeature } from "../../shared/types";
import { recentKeys } from "../hooks/useClearedRecents";
import { distanceMeters } from "../map/geometry";
import { areStreetsSimilar } from "./eventGroups";

const STORAGE_KEY: string = "cgm-slow-traffic-notices-v2";
// The same time an incident is remembered.
const KEEP_MILLISECONDS: number = 3 * 60 * 60 * 1000;
const SAME_STREET_RADIUS_METERS: number = 500;
// When Waze gives no street for one of the two.
const UNKNOWN_STREET_RADIUS_METERS: number = 200;
// Two streets this close meet at a corner. It covers the width of an avenue, and is well under the length of a block, so
// parallel streets are not joined.
const TOUCHING_METERS: number = 40;
// Nothing joins a demora farther than this from where it started, so one does not swallow a whole avenue.
const MAXIMUM_SPREAD_METERS: number = 2000;
// Distance between the points kept of a line. Waze gives only the ends of a straight stretch, however long;
// with this step, two lines that cross always have two points within TOUCHING_METERS.
const PATH_STEP_METERS: number = 40;
// A point closer than this to one already kept adds nothing.
const SAME_POINT_METERS: number = 10;
const DELAY_LEVEL: number = 4;
export const BLOCKED_LEVEL: number = 5;
// Below level 5, a line that costs a driver less than this is not worth a notice (a red light, for example).
const MINIMUM_DELAY_SECONDS: number = 60;

// Waze's levels, in the order of the switches of the sidebar. Level 5 is a street with no way through, which Waze sends
// with a delay of -1; the slowest queue that still moves is a 4.
export const SLOW_TRAFFIC_LEVELS: Array<{ level: number; label: string }> = [
  { level: 1, label: "Nivel 1 · Leve" },
  { level: 2, label: "Nivel 2 · Moderado" },
  { level: 3, label: "Nivel 3 · Lento" },
  { level: 4, label: "Nivel 4 · Casi detenido" },
  { level: 5, label: "Nivel 5 · Calle bloqueada" },
];

export const DEFAULT_SLOW_TRAFFIC_LEVELS: number[] = [DELAY_LEVEL];

// A demora is announced only if some part of it is this close to a camera, whatever the chosen area: about two blocks,
// so the operator can look at it.
export const SLOW_TRAFFIC_CAMERA_RADIUS_METERS: number = 200;

// The drivers' reports have no level, so each kind takes the one of the line that looks like it.
const REPORT_LEVELS: Record<string, number> = { JAM_LIGHT_TRAFFIC: 1, JAM_MODERATE_TRAFFIC: 2, JAM_HEAVY_TRAFFIC: 3, JAM_STAND_STILL_TRAFFIC: 4 };
const UNKNOWN_REPORT_LEVEL: number = 2;

// Something slow in the feed right now: a congestion line or a driver's report.
export interface SlowTraffic {
  // What a click opens on the map.
  selection: { kind: "line" | "alert"; identifier: string };
  label: "Calle bloqueada" | "Demora" | "Tránsito lento";
  street: string;
  // "Nivel 4 · Retraso 4 min · 9 km/h", or the driver's report.
  detail: string;
  // "650 m", or "" when unknown.
  length: string;
  color: string;
  // Middle of the line, or the point of the report.
  coordinates: LatitudeLongitude;
  points: LatitudeLongitude[];
  // Close to a camera and, with "Solo calles con ómnibus", on a street with buses. Only an incident with some part like
  // this is announced. The rest is here because it may join two parts.
  canBeAnnounced: boolean;
}

export interface SlowTrafficNotice extends SlowTraffic {
  // Its key in "Recientes" (src/hooks/useClearedRecents.ts).
  key: string;
  createdAt: number;
  // The other streets of the incident, when it takes several.
  otherStreets: string[];
}

// A demora already announced: every Waze identifier it has had and everywhere its queue has been.
interface RememberedDemora {
  key: string;
  streets: string[];
  identifiers: string[];
  // The middle of the line that started it.
  origin: LatitudeLongitude;
  path: LatitudeLongitude[];
  createdAt: number;
  lastSeenAt: number;
}

// "Calle bloqueada · José Castro", or "Calles bloqueadas · José Castro y 3 más".
export function describeSlowTraffic({ label, street, otherStreets }: SlowTrafficNotice): string {
  const title: string = label === "Calle bloqueada" && otherStreets.length ? "Calles bloqueadas" : label;
  return `${title} · ${street || "sin calle"}${otherStreets.length ? ` y ${otherStreets.length} más` : ""}`;
}

function labelOfLevel(level: number): SlowTraffic["label"] {
  if (level >= BLOCKED_LEVEL) return "Calle bloqueada";
  return level >= DELAY_LEVEL ? "Demora" : "Tránsito lento";
}

// A blocked street has no delay or speed worth telling.
export function describeLine({ level, delaySeconds, speedKmh }: NonNullable<WazeLineFeature["jam"]>): string {
  return [
    `Nivel ${level}`,
    delaySeconds > 0 ? `Retraso ${Math.round(delaySeconds / 60)} min` : "",
    speedKmh === null || level >= BLOCKED_LEVEL ? "" : `${Math.round(speedKmh)} km/h`,
  ].filter(Boolean).join(" · ");
}

// The slow traffic of the feed with one of the chosen levels, the worst first and the lines before the reports, which
// say less.
export function findSlowTraffic(alerts: WazeAlertFeature[], lines: WazeLineFeature[], levels: number[], isNearCamera: (coordinates: LatitudeLongitude) => boolean): SlowTraffic[] {
  const slowLines: Array<Omit<SlowTraffic, "canBeAnnounced">> = lines
    .filter(({ jam }: WazeLineFeature) => jam && levels.includes(jam.level) && (jam.level >= BLOCKED_LEVEL || jam.delaySeconds >= MINIMUM_DELAY_SECONDS))
    .sort((first: WazeLineFeature, second: WazeLineFeature) => second.jam!.level - first.jam!.level || second.jam!.delaySeconds - first.jam!.delaySeconds || first.identifier.localeCompare(second.identifier))
    .map((line: WazeLineFeature) => ({
      selection: { kind: "line", identifier: line.identifier },
      label: labelOfLevel(line.jam!.level),
      street: line.street,
      detail: describeLine(line.jam!),
      length: line.jam!.lengthMeters ? `${Math.round(line.jam!.lengthMeters)} m` : "",
      color: line.color,
      coordinates: line.coordinates[Math.floor(line.coordinates.length / 2)],
      points: line.coordinates,
    }));
  const levelOfReport = (alert: WazeAlertFeature): number => REPORT_LEVELS[alert.alertSubtype] ?? UNKNOWN_REPORT_LEVEL;
  const reports: Array<Omit<SlowTraffic, "canBeAnnounced">> = alerts
    .filter((alert: WazeAlertFeature) => alert.alertType === "JAM" && levels.includes(levelOfReport(alert)))
    .map((alert: WazeAlertFeature) => ({
      selection: { kind: "alert", identifier: alert.identifier },
      label: labelOfLevel(levelOfReport(alert)),
      street: alert.street,
      detail: `Nivel ${levelOfReport(alert)} · Reporte de un conductor`,
      length: "",
      color: alert.color,
      coordinates: alert.coordinates,
      points: [alert.coordinates],
    }));
  return [...slowLines, ...reports].map((slow) => ({ ...slow, canBeAnnounced: pathAlong(slow.points).some(isNearCamera) }));
}

// Points along a line every PATH_STEP_METERS at most, so two lines are compared by where they run and not only by the
// corners that Waze sends. Rounded to about a meter, because they are stored.
function pathAlong(points: LatitudeLongitude[]): LatitudeLongitude[] {
  const path: LatitudeLongitude[] = points.slice(0, 1);
  points.slice(1).forEach((end: LatitudeLongitude, index: number) => {
    const start: LatitudeLongitude = points[index];
    const stepCount: number = Math.max(1, Math.ceil(distanceMeters(start, end) / PATH_STEP_METERS));
    for (let step: number = 1; step <= stepCount; step += 1) {
      path.push([start[0] + ((end[0] - start[0]) * step) / stepCount, start[1] + ((end[1] - start[1]) * step) / stepCount]);
    }
  });
  return path.map(([latitude, longitude]: LatitudeLongitude): LatitudeLongitude => [Number(latitude.toFixed(5)), Number(longitude.toFixed(5))]);
}

function isPathWithin(path: LatitudeLongitude[], points: LatitudeLongitude[], radius: number): boolean {
  return path.some((point: LatitudeLongitude) => points.some((other: LatitudeLongitude) => distanceMeters(point, other) <= radius));
}

// Something slow of the feed with its path worked out, or a demora already known: what the rule below compares.
interface IncidentPart {
  streets: string[];
  path: LatitudeLongitude[];
}

interface SlowPiece extends IncidentPart {
  slow: SlowTraffic;
}

// The rule of the header: whether two parts belong to the same incident. Called for two pieces of the feed and for a
// piece and a demora of the memory.
function isSameIncident(first: IncidentPart, second: IncidentPart): boolean {
  const isUnnamed = ({ streets }: IncidentPart): boolean => !streets.some(Boolean);
  const sharesStreet = (): boolean => first.streets.some((street: string) => street && second.streets.some((other: string) => other && areStreetsSimilar(street, other)));
  const radius: number = isUnnamed(first) || isUnnamed(second) ? UNKNOWN_STREET_RADIUS_METERS : sharesStreet() ? SAME_STREET_RADIUS_METERS : TOUCHING_METERS;
  return isPathWithin(first.path, second.path, radius);
}

function isWithinSpread(path: LatitudeLongitude[], origin: LatitudeLongitude): boolean {
  return isPathWithin(path, [origin], MAXIMUM_SPREAD_METERS);
}

// Puts together the pieces of the feed that are one incident, so two streets joined only by a third one count as one from
// the first moment. Each group starts at the worst piece left and grows from piece to piece.
function groupPieces(slowTraffic: SlowTraffic[]): SlowPiece[][] {
  let waiting: SlowPiece[] = slowTraffic.map((slow: SlowTraffic) => ({ slow, streets: [slow.street], path: pathAlong(slow.points) }));
  const groups: SlowPiece[][] = [];
  while (waiting.length) {
    const [firstPiece, ...others] = waiting;
    const group: SlowPiece[] = [firstPiece];
    waiting = others;
    // `group` grows while it is walked, so the neighbours of each new piece are looked for too.
    for (const piece of group) {
      const joins = (candidate: SlowPiece): boolean => isWithinSpread(candidate.path, firstPiece.slow.coordinates) && isSameIncident(piece, candidate);
      const joined: Set<SlowPiece> = new Set(waiting.filter(joins));
      group.push(...joined);
      waiting = waiting.filter((candidate: SlowPiece) => !joined.has(candidate));
    }
    groups.push(group);
  }
  return groups;
}

// Adds to a demora what is new of other parts: identifiers, streets, and the stretches where it had not been yet.
function extendDemora(demora: RememberedDemora, identifiers: string[], parts: IncidentPart[], now: number): RememberedDemora {
  const path: LatitudeLongitude[] = [...demora.path];
  parts.forEach((part: IncidentPart) => part.path.forEach((point: LatitudeLongitude) => {
    if (!isPathWithin([point], path, SAME_POINT_METERS)) path.push(point);
  }));
  return {
    ...demora,
    identifiers: [...new Set([...demora.identifiers, ...identifiers])],
    streets: [...new Set([...demora.streets, ...parts.flatMap((part: IncidentPart) => part.streets)])].filter(Boolean),
    path,
    lastSeenAt: now,
  };
}

// The notice of a group: its worst piece among those that can be announced, which is also what a click opens, and the names of
// its other streets.
function noticeOfGroup(group: SlowPiece[], key: string, createdAt: number): SlowTrafficNotice {
  const { slow }: SlowPiece = group.find((piece: SlowPiece) => piece.slow.canBeAnnounced) ?? group[0];
  const otherStreets: string[] = [];
  group.forEach(({ slow: { street } }: SlowPiece) => {
    if (street && ![slow.street, ...otherStreets].some((known: string) => known && areStreetsSimilar(known, street))) otherStreets.push(street);
  });
  // The length of one block says nothing about several streets.
  const extent: string = otherStreets.length ? `También ${otherStreets.join(", ")}` : slow.length;
  return { ...slow, detail: [slow.detail, extent].filter(Boolean).join(" · "), key, createdAt, otherStreets };
}

// Turns what is slow now into notices, one per incident. A known demora keeps its key and its time. `added` are the new
// ones, the only ones to announce. Called by the hook below on every answer of Waze.
export function updateSlowTrafficNotices(slowTraffic: SlowTraffic[], remembered: RememberedDemora[], now: number): { notices: SlowTrafficNotice[]; added: SlowTrafficNotice[]; remembered: RememberedDemora[] } {
  let demoras: RememberedDemora[] = remembered.filter((demora: RememberedDemora) => now - demora.lastSeenAt < KEEP_MILLISECONDS);
  const groupsByKey: Map<string, SlowPiece[]> = new Map();
  const addedKeys: Set<string> = new Set();
  groupPieces(slowTraffic)
    .filter((group: SlowPiece[]) => group.some((piece: SlowPiece) => piece.slow.canBeAnnounced))
    .forEach((group: SlowPiece[]) => {
      const identifiers: string[] = group.map((piece: SlowPiece) => piece.slow.selection.identifier);
      const matches: RememberedDemora[] = demoras.filter((demora: RememberedDemora) =>
        demora.identifiers.some((identifier: string) => identifiers.includes(identifier)) ||
        group.some((piece: SlowPiece) => isWithinSpread(piece.path, demora.origin) && isSameIncident(piece, demora)));
      if (!matches.length) {
        const { slow, path }: SlowPiece = group[0];
        // With the time in the key, the same place on another occasion is a new item of "Recientes".
        const key: string = recentKeys.slowTraffic(slow.selection.identifier, now);
        demoras.push(extendDemora({ key, streets: [], identifiers: [], origin: slow.coordinates, path, createdAt: now, lastSeenAt: now }, identifiers, group, now));
        groupsByKey.set(key, group);
        addedKeys.add(key);
        return;
      }
      // Demoras that were apart until a street joined them become the oldest one, and only its item stays.
      const [oldest, ...later] = [...matches].sort((first: RememberedDemora, second: RememberedDemora) => first.createdAt - second.createdAt);
      const absorbed: RememberedDemora[] = later.filter((demora: RememberedDemora) => isWithinSpread([demora.origin], oldest.origin));
      const extended: RememberedDemora = extendDemora(oldest, [...identifiers, ...absorbed.flatMap((demora: RememberedDemora) => demora.identifiers)], [...group, ...absorbed], now);
      const pieces: SlowPiece[] = [...(groupsByKey.get(oldest.key) ?? []), ...absorbed.flatMap((demora: RememberedDemora) => groupsByKey.get(demora.key) ?? []), ...group];
      absorbed.forEach((demora: RememberedDemora) => {
        groupsByKey.delete(demora.key);
        addedKeys.delete(demora.key);
      });
      demoras = demoras.filter((demora: RememberedDemora) => !absorbed.includes(demora)).map((demora: RememberedDemora) => (demora === oldest ? extended : demora));
      groupsByKey.set(oldest.key, pieces);
    });
  const createdAtByKey: Map<string, number> = new Map(demoras.map((demora: RememberedDemora) => [demora.key, demora.createdAt]));
  const notices: SlowTrafficNotice[] = [...groupsByKey].map(([key, group]: [string, SlowPiece[]]) => noticeOfGroup(group, key, createdAtByKey.get(key) ?? now));
  return { notices, added: notices.filter((notice: SlowTrafficNotice) => addedKeys.has(notice.key)), remembered: demoras };
}

function readRemembered(): RememberedDemora[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    // Until 2.70.0 a demora had one `street`.
    return Array.isArray(stored) ? (stored as Array<RememberedDemora & { street?: string }>).map(({ street, ...demora }) => ({ ...demora, streets: demora.streets ?? [street ?? ""] })) : [];
  } catch {
    return [];
  }
}

const NO_NOTICES: SlowTrafficNotice[] = [];

// `slowTraffic` is null while no level is chosen or the feed has not arrived. `onAnnounce` receives the notices that
// deserve a pop-up and a sound, and must be stable.
export function useSlowTrafficNotices(slowTraffic: SlowTraffic[] | null, onAnnounce: (notices: SlowTrafficNotice[]) => void): SlowTrafficNotice[] {
  const [notices, setNotices] = useState<SlowTrafficNotice[]>(NO_NOTICES);
  const rememberedReference = useRef<RememberedDemora[] | null>(null);
  useEffect(() => {
    if (!slowTraffic) {
      setNotices(NO_NOTICES);
      return;
    }
    const update = updateSlowTrafficNotices(slowTraffic, rememberedReference.current ?? readRemembered(), Date.now());
    rememberedReference.current = update.remembered;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(update.remembered));
    } catch {
      // Without storage they are announced again after a reload.
    }
    setNotices(update.notices);
    if (update.added.length) onAnnounce(update.added);
  }, [slowTraffic, onAnnounce]);
  return notices;
}
