// "Avisar demoras y tránsito lento" (Waze options of the left sidebar, off by default): notices of the congestion lines
// and the drivers' traffic reports of the Waze feed. src/App.tsx passes what is inside the operator's area, announces
// the new notices, and hands the list to "Recientes" in src/components/AlertsDrawer.tsx.
//
// Waze cuts one queue in several lines, gives it new identifiers as it grows, and drivers report it on top. So what is
// slow on one street within 500 m is one notice, and it is remembered until 30 minutes after it leaves the feed: while
// it lasts, or if it comes back sooner, it is not announced again.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude, WazeAlertFeature, WazeLineFeature } from "../../shared/types";
import { recentKeys } from "../hooks/useClearedRecents";
import { distanceMeters } from "../map/geometry";
import { areStreetsSimilar } from "./eventGroups";

const STORAGE_KEY: string = "cgm-slow-traffic-notices-v1";
const KEEP_MILLISECONDS: number = 30 * 60000;
const SAME_STREET_RADIUS_METERS: number = 500;
// When Waze gives no street for one of the two.
const UNKNOWN_STREET_RADIUS_METERS: number = 200;
// Waze's level goes from 0 (free) to 5 (blocked). From 3 on the traffic is slow, and from 4 on it is a "Demora".
const SLOW_LEVEL: number = 3;
const DELAY_LEVEL: number = 4;
// A line that costs a driver less than this is not worth a notice (a red light, for example). Closed streets come with
// a delay of -1, so this leaves them out too.
const MINIMUM_DELAY_SECONDS: number = 60;

// Something slow in the feed right now: a congestion line or a driver's report.
export interface SlowTraffic {
  // What a click opens on the map.
  selection: { kind: "line" | "alert"; identifier: string };
  label: "Demora" | "Tránsito lento";
  street: string;
  // "Retraso 4 min · 9 km/h · 650 m", or the driver's report.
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

// A notice already announced, with where it was the last time Waze had it.
interface RememberedNotice {
  key: string;
  street: string;
  points: LatitudeLongitude[];
  createdAt: number;
  lastSeenAt: number;
}

export function describeSlowTraffic({ label, street }: SlowTraffic): string {
  return `${label} · ${street || "sin calle"}`;
}

function describeLine({ delaySeconds, speedKmh, lengthMeters }: NonNullable<WazeLineFeature["jam"]>): string {
  return [`Retraso ${Math.round(delaySeconds / 60)} min`, speedKmh === null ? "" : `${Math.round(speedKmh)} km/h`, lengthMeters ? `${Math.round(lengthMeters)} m` : ""].filter(Boolean).join(" · ");
}

// The slow traffic of the feed, the worst first and the lines before the reports, which say less.
export function findSlowTraffic(alerts: WazeAlertFeature[], lines: WazeLineFeature[]): SlowTraffic[] {
  const slowLines: SlowTraffic[] = lines
    .filter(({ jam }: WazeLineFeature) => jam && jam.level >= SLOW_LEVEL && jam.delaySeconds >= MINIMUM_DELAY_SECONDS)
    .sort((first: WazeLineFeature, second: WazeLineFeature) => second.jam!.level - first.jam!.level || second.jam!.delaySeconds - first.jam!.delaySeconds)
    .map((line: WazeLineFeature) => ({
      selection: { kind: "line", identifier: line.identifier },
      label: line.jam!.level >= DELAY_LEVEL ? "Demora" : "Tránsito lento",
      street: line.street,
      detail: describeLine(line.jam!),
      color: line.color,
      coordinates: line.coordinates[Math.floor(line.coordinates.length / 2)],
      points: line.coordinates,
    }));
  const reports: SlowTraffic[] = alerts
    .filter((alert: WazeAlertFeature) => alert.alertType === "JAM" && alert.alertSubtype !== "JAM_LIGHT_TRAFFIC")
    .map((alert: WazeAlertFeature) => ({
      selection: { kind: "alert", identifier: alert.identifier },
      label: /HEAVY|STAND_STILL/.test(alert.alertSubtype) ? "Demora" : "Tránsito lento",
      street: alert.street,
      detail: "Reporte de un conductor",
      color: alert.color,
      coordinates: alert.coordinates,
      points: [alert.coordinates],
    }));
  return [...slowLines, ...reports];
}

type Place = Pick<SlowTraffic, "street" | "points">;

function isSameQueue(first: Place, second: Place): boolean {
  if (!areStreetsSimilar(first.street, second.street)) return false;
  const radius: number = first.street && second.street ? SAME_STREET_RADIUS_METERS : UNKNOWN_STREET_RADIUS_METERS;
  return first.points.some((point: LatitudeLongitude) => second.points.some((other: LatitudeLongitude) => distanceMeters(point, other) <= radius));
}

// Turns what is slow now into notices. One that was remembered keeps its key and its time. `added` are the new ones.
export function updateSlowTrafficNotices(slowTraffic: SlowTraffic[], remembered: RememberedNotice[], now: number): { notices: SlowTrafficNotice[]; added: SlowTrafficNotice[]; remembered: RememberedNotice[] } {
  const known: RememberedNotice[] = remembered.filter((notice: RememberedNotice) => now - notice.lastSeenAt < KEEP_MILLISECONDS);
  const notices: SlowTrafficNotice[] = [];
  const added: SlowTrafficNotice[] = [];
  const usedKeys: Set<string> = new Set();
  slowTraffic.forEach((slow: SlowTraffic) => {
    if (notices.some((notice: SlowTrafficNotice) => isSameQueue(notice, slow))) return;
    const matches: RememberedNotice[] = known.filter((notice: RememberedNotice) => isSameQueue(notice, slow));
    const match: RememberedNotice | undefined = matches.find((notice: RememberedNotice) => !usedKeys.has(notice.key));
    // A piece of a queue that broke in two: the other piece already has its notice.
    if (!match && matches.length) return;
    // With the time in the key, the same queue on another occasion is a new item of "Recientes".
    const notice: SlowTrafficNotice = { ...slow, key: match?.key ?? recentKeys.slowTraffic(slow.selection.identifier, now), createdAt: match?.createdAt ?? now };
    usedKeys.add(notice.key);
    notices.push(notice);
    if (!match) added.push(notice);
  });
  return {
    notices,
    added,
    remembered: [
      ...known.filter((notice: RememberedNotice) => !usedKeys.has(notice.key)),
      ...notices.map(({ key, street, points, createdAt }: SlowTrafficNotice) => ({ key, street, points, createdAt, lastSeenAt: now })),
    ],
  };
}

function readRemembered(): RememberedNotice[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? (stored as RememberedNotice[]) : [];
  } catch {
    return [];
  }
}

const NO_NOTICES: SlowTrafficNotice[] = [];

// `slowTraffic` is null while the switch is off or the feed has not arrived. `onAnnounce` receives the notices that
// deserve a pop-up and a sound, and must be stable.
export function useSlowTrafficNotices(slowTraffic: SlowTraffic[] | null, onAnnounce: (notices: SlowTrafficNotice[]) => void): SlowTrafficNotice[] {
  const [notices, setNotices] = useState<SlowTrafficNotice[]>(NO_NOTICES);
  const rememberedReference = useRef<RememberedNotice[] | null>(null);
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
