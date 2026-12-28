// "Avisar demoras" (Waze options of the left sidebar): notices of the congestion lines and the drivers' traffic reports
// of the Waze feed, for the levels chosen there (settings.slowTrafficLevels, 4 and 5 by default). src/App.tsx passes what
// is inside the operator's area, only what runs close to a camera counts, announces the new notices, and hands the list to "Recientes" in
// src/components/AlertsDrawer.tsx.
//
// Waze cuts one queue in several lines, gives it new identifiers as it grows, and drivers report it on top. So a demora
// is remembered like an incident (src/waze/eventGroups.ts): everything on one street within 500 m of anywhere the queue
// has already been is the same demora, until 3 hours after Waze last sent it with a chosen level. It is announced once;
// if it moves, breaks in pieces, changes level or comes back in that time, its item of "Recientes" is updated in silence.
// The memory is kept in this browser and survives a reload.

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
// Nothing joins a demora farther than this from where it started, so one does not swallow a whole avenue.
const MAXIMUM_SPREAD_METERS: number = 2000;
// Distance between the points kept of a line. Waze gives only the ends of a straight stretch, however long.
const PATH_STEP_METERS: number = 100;
const DELAY_LEVEL: number = 4;
const BLOCKED_LEVEL: number = 5;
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

export const DEFAULT_SLOW_TRAFFIC_LEVELS: number[] = [DELAY_LEVEL, BLOCKED_LEVEL];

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
  // "Nivel 4 · Retraso 4 min · 9 km/h · 650 m", or the driver's report.
  detail: string;
  color: string;
  // Middle of the line, or the point of the report.
  coordinates: LatitudeLongitude;
  points: LatitudeLongitude[];
}

export interface SlowTrafficNotice extends SlowTraffic {
  // Its key in "Recientes" (src/hooks/useClearedRecents.ts).
  key: string;
  createdAt: number;
}

// A demora already announced: every Waze identifier it has had and everywhere its queue has been.
interface RememberedDemora {
  key: string;
  street: string;
  identifiers: string[];
  // The middle of the line that started it.
  origin: LatitudeLongitude;
  path: LatitudeLongitude[];
  createdAt: number;
  lastSeenAt: number;
}

export function describeSlowTraffic({ label, street }: SlowTraffic): string {
  return `${label} · ${street || "sin calle"}`;
}

function labelOfLevel(level: number): SlowTraffic["label"] {
  if (level >= BLOCKED_LEVEL) return "Calle bloqueada";
  return level >= DELAY_LEVEL ? "Demora" : "Tránsito lento";
}

// A blocked street has no delay or speed worth telling.
function describeLine({ level, delaySeconds, speedKmh, lengthMeters }: NonNullable<WazeLineFeature["jam"]>): string {
  return [
    `Nivel ${level}`,
    delaySeconds > 0 ? `Retraso ${Math.round(delaySeconds / 60)} min` : "",
    speedKmh === null || level >= BLOCKED_LEVEL ? "" : `${Math.round(speedKmh)} km/h`,
    lengthMeters ? `${Math.round(lengthMeters)} m` : "",
  ].filter(Boolean).join(" · ");
}

// The slow traffic of the feed with one of the chosen levels and close to a camera, the worst first and the lines before the reports, which
// say less.
export function findSlowTraffic(alerts: WazeAlertFeature[], lines: WazeLineFeature[], levels: number[], isNearCamera: (coordinates: LatitudeLongitude) => boolean): SlowTraffic[] {
  const slowLines: SlowTraffic[] = lines
    .filter(({ jam }: WazeLineFeature) => jam && levels.includes(jam.level) && (jam.level >= BLOCKED_LEVEL || jam.delaySeconds >= MINIMUM_DELAY_SECONDS))
    .sort((first: WazeLineFeature, second: WazeLineFeature) => second.jam!.level - first.jam!.level || second.jam!.delaySeconds - first.jam!.delaySeconds)
    .map((line: WazeLineFeature) => ({
      selection: { kind: "line", identifier: line.identifier },
      label: labelOfLevel(line.jam!.level),
      street: line.street,
      detail: describeLine(line.jam!),
      color: line.color,
      coordinates: line.coordinates[Math.floor(line.coordinates.length / 2)],
      points: line.coordinates,
    }));
  const levelOfReport = (alert: WazeAlertFeature): number => REPORT_LEVELS[alert.alertSubtype] ?? UNKNOWN_REPORT_LEVEL;
  const reports: SlowTraffic[] = alerts
    .filter((alert: WazeAlertFeature) => alert.alertType === "JAM" && levels.includes(levelOfReport(alert)))
    .map((alert: WazeAlertFeature) => ({
      selection: { kind: "alert", identifier: alert.identifier },
      label: labelOfLevel(levelOfReport(alert)),
      street: alert.street,
      detail: `Nivel ${levelOfReport(alert)} · Reporte de un conductor`,
      color: alert.color,
      coordinates: alert.coordinates,
      points: [alert.coordinates],
    }));
  return [...slowLines, ...reports].filter((slow: SlowTraffic) => pathAlong(slow.points).some(isNearCamera));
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

// Whether something slow is one more piece of a demora already known, when its identifier is new.
function isSameDemora(demora: RememberedDemora, street: string, path: LatitudeLongitude[]): boolean {
  if (!areStreetsSimilar(demora.street, street)) return false;
  const radius: number = demora.street && street ? SAME_STREET_RADIUS_METERS : UNKNOWN_STREET_RADIUS_METERS;
  return isPathWithin(path, demora.path, radius) && isPathWithin(path, [demora.origin], MAXIMUM_SPREAD_METERS);
}

// Turns what is slow now into notices, one per demora, showing its worst piece. A known demora keeps its key and its
// time. `added` are the new ones, the only ones to announce. Called by the hook below on every answer of Waze.
export function updateSlowTrafficNotices(slowTraffic: SlowTraffic[], remembered: RememberedDemora[], now: number): { notices: SlowTrafficNotice[]; added: SlowTrafficNotice[]; remembered: RememberedDemora[] } {
  const demoras: RememberedDemora[] = remembered.filter((demora: RememberedDemora) => now - demora.lastSeenAt < KEEP_MILLISECONDS);
  const noticeByKey: Map<string, SlowTrafficNotice> = new Map();
  const added: SlowTrafficNotice[] = [];
  slowTraffic.forEach((slow: SlowTraffic) => {
    const identifier: string = slow.selection.identifier;
    const path: LatitudeLongitude[] = pathAlong(slow.points);
    const knownIndex: number = demoras.findIndex((demora: RememberedDemora) => demora.identifiers.includes(identifier));
    const demoraIndex: number = knownIndex >= 0 ? knownIndex : demoras.findIndex((demora: RememberedDemora) => isSameDemora(demora, slow.street, path));
    if (demoraIndex < 0) {
      // With the time in the key, the same queue on another occasion is a new item of "Recientes".
      const key: string = recentKeys.slowTraffic(identifier, now);
      const notice: SlowTrafficNotice = { ...slow, key, createdAt: now };
      demoras.push({ key, street: slow.street, identifiers: [identifier], origin: slow.coordinates, path, createdAt: now, lastSeenAt: now });
      noticeByKey.set(key, notice);
      added.push(notice);
      return;
    }
    const demora: RememberedDemora = demoras[demoraIndex];
    demoras[demoraIndex] = {
      ...demora,
      street: demora.street || slow.street,
      identifiers: knownIndex >= 0 ? demora.identifiers : [...demora.identifiers, identifier],
      // Only the stretches where the queue had not been yet.
      path: [...demora.path, ...path.filter((point: LatitudeLongitude) => !isPathWithin([point], demora.path, PATH_STEP_METERS / 2))],
      lastSeenAt: now,
    };
    if (!noticeByKey.has(demora.key)) noticeByKey.set(demora.key, { ...slow, key: demora.key, createdAt: demora.createdAt });
  });
  return { notices: [...noticeByKey.values()], added, remembered: demoras };
}

function readRemembered(): RememberedDemora[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? (stored as RememberedDemora[]) : [];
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
