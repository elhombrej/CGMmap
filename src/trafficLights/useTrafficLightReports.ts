// Traffic-light reports from the public intake sheet, for the "Semáforos" layer. Polls Apps Script
// (?src=semaforos, apps-script/TrafficLights.gs) every POLL_MINUTES, even with the map layer off (notices always arrive), places each typed
// location on the map (placeValidation.ts), groups the reports of the same corner, and calls `onNewReports`
// with the reports it has not seen before (only today's and last night's, and never the ones already solved),
// so src/App.tsx can show a toast, play the sound and send a browser notice. The reports already notified are remembered in localStorage, so a reload does not repeat them.
// MapView draws `groups`; the Sidebar lists `unplaced` with a link to fix each cell.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { fetchApiText } from "../api";
import { normalizePlaceText, placeTrafficLightLocations, type ValidatedPlace } from "./placeValidation";

// One row of the sheet as Apps Script sends it (the phone number is never sent).
interface RawTrafficLightReport {
  key: string;
  row: number;
  reportedAt: number;
  locationText: string;
  reason: string;
  entryType: string;
  status: string;
  notifiedBy: string;
}

interface TrafficLightResponse {
  generatedAt: number;
  sheetId: string;
  sheetGid: string;
  reports: RawTrafficLightReport[];
}

// "new": nobody handled it yet. "in_progress": derived, waiting for works, power cut… "resolved": fixed.
export type TrafficLightStatusKind = "new" | "in_progress" | "resolved";

export interface TrafficLightReport extends RawTrafficLightReport {
  statusKind: TrafficLightStatusKind;
  // null while the address service has not answered for this text yet (tried again on the next poll).
  place: ValidatedPlace | null;
  // Opens the sheet on this row's "Ubicación" cell, to correct it by hand.
  cellUrl: string;
}

// Every report of one corner, newest first. The newest report decides the state of the pin.
export interface TrafficLightGroup {
  identifier: string;
  coordinates: LatitudeLongitude;
  place: ValidatedPlace;
  reports: TrafficLightReport[];
  statusKind: TrafficLightStatusKind;
  latestAt: number;
}

export interface TrafficLightState {
  groups: TrafficLightGroup[];
  // Open reports from today and last night (the same ones that raise notices), newest first, for the alerts drawer.
  recentOpenReports: TrafficLightReport[];
  unplaced: TrafficLightReport[];
  sheetUrl: string;
  // True while new places are being looked up. A report without a place while this is false means the
  // address service did not answer the last attempt (it is tried again on the next poll).
  isLookingUpPlaces: boolean;
  loadedAt: number | null;
  errorMessage: string;
}

const POLL_MINUTES: number = 3;
const NOTIFIED_STORAGE_KEY: string = "cgm-traffic-light-notified-v1";
// Only reports from today (Montevideo time) and from the previous night, starting at this hour, are announced.
const PREVIOUS_NIGHT_START_HOUR: number = 18;
// Uruguay is UTC-3 all year.
const MONTEVIDEO_OFFSET_MILLISECONDS: number = -3 * 3600000;

// The earliest report time that still deserves a notice: 18:00 (Montevideo) of the previous day.
export function notificationWindowStart(now: number): number {
  const local: Date = new Date(now + MONTEVIDEO_OFFSET_MILLISECONDS);
  const todayMidnightUtc: number = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate()) - MONTEVIDEO_OFFSET_MILLISECONDS;
  return todayMidnightUtc - (24 - PREVIOUS_NIGHT_START_HOUR) * 3600000;
}
// A fixed traffic light stays on the map (muted) this long after its last report, then disappears.
const RESOLVED_VISIBLE_MILLISECONDS: number = 12 * 3600000;

// The free-text status column -> the three states the map uses.
function classifyStatus(status: string): TrafficLightStatusKind {
  const text: string = status.toLowerCase().trim();
  if (/^(solucionad|funcionand|encendid|normal)/.test(text)) return "resolved";
  return text && text !== "-" ? "in_progress" : "new";
}

// The corner a place belongs to (points closer than about 11 m count as the same corner). The alerts drawer
// uses it to open the right pin for a report.
export function trafficLightGroupIdentifier(coordinates: LatitudeLongitude): string {
  return `${coordinates[0].toFixed(4)},${coordinates[1].toFixed(4)}`;
}

// Groups placed reports by corner (trafficLightGroupIdentifier).
function groupReports(reports: TrafficLightReport[], now: number): TrafficLightGroup[] {
  const groups: Map<string, TrafficLightGroup> = new Map();
  reports.forEach((report: TrafficLightReport) => {
    const place: ValidatedPlace | null = report.place;
    if (!place?.coordinates) return;
    const identifier: string = trafficLightGroupIdentifier(place.coordinates);
    const group: TrafficLightGroup | undefined = groups.get(identifier);
    if (group) group.reports.push(report);
    else groups.set(identifier, { identifier, coordinates: place.coordinates, place, reports: [report], statusKind: report.statusKind, latestAt: report.reportedAt });
  });
  return [...groups.values()]
    .map((group: TrafficLightGroup) => {
      const reportsNewestFirst: TrafficLightReport[] = [...group.reports].sort((first, second) => second.reportedAt - first.reportedAt);
      // A corner counts as doubtful only if every report placed there is doubtful.
      const place: ValidatedPlace = reportsNewestFirst.find((report) => report.place?.confidence === "ok")?.place ?? group.place;
      return { ...group, place, reports: reportsNewestFirst, statusKind: reportsNewestFirst[0].statusKind, latestAt: reportsNewestFirst[0].reportedAt };
    })
    .filter((group: TrafficLightGroup) => group.statusKind !== "resolved" || now - group.latestAt < RESOLVED_VISIBLE_MILLISECONDS)
    .sort((first, second) => second.latestAt - first.latestAt);
}

function readNotifiedKeys(): Set<string> | null {
  try {
    const stored: string | null = localStorage.getItem(NOTIFIED_STORAGE_KEY);
    return stored ? new Set(JSON.parse(stored) as string[]) : null;
  } catch {
    return null;
  }
}

// Polls while `isEnabled`; `onNewReports` receives the reports not announced before (already placed).
export function useTrafficLightReports(isEnabled: boolean, onNewReports: (reports: TrafficLightReport[]) => void): TrafficLightState {
  const [state, setState] = useState<TrafficLightState>({ groups: [], recentOpenReports: [], unplaced: [], sheetUrl: "", isLookingUpPlaces: false, loadedAt: null, errorMessage: "" });
  const onNewReportsReference = useRef(onNewReports);
  onNewReportsReference.current = onNewReports;

  useEffect(() => {
    if (!isEnabled) return;
    let isCancelled: boolean = false;
    // True while new places are being looked up, so a slow round is not started twice by the next poll.
    let isLookingUp: boolean = false;
    // Builds the state from the reports and the places known so far.
    const publish = (answer: TrafficLightResponse, places: Map<string, ValidatedPlace>, isLookingUpPlaces: boolean): TrafficLightReport[] => {
      const sheetUrl: string = `https://docs.google.com/spreadsheets/d/${answer.sheetId}/edit#gid=${answer.sheetGid}`;
      const now: number = Date.now();
      const reports: TrafficLightReport[] = answer.reports.map((report: RawTrafficLightReport) => {
        const place: ValidatedPlace | null = places.get(normalizePlaceText(report.locationText)) ?? null;
        return { ...report, statusKind: classifyStatus(report.status), place, cellUrl: `${sheetUrl}&range=E${report.row}` };
      });
      const windowStart: number = notificationWindowStart(now);
      setState({
        groups: groupReports(reports, now),
        recentOpenReports: reports.filter((report: TrafficLightReport) => report.reportedAt >= windowStart && report.statusKind !== "resolved"),
        unplaced: reports.filter((report: TrafficLightReport) => !report.place?.coordinates && report.statusKind !== "resolved"),
        sheetUrl,
        isLookingUpPlaces,
        loadedAt: now,
        errorMessage: "",
      });
      return reports;
    };

    // One poll: draw and announce at once with the places already known, then look up the new places (which
    // can take a while when the address service is slow) and draw again.
    const poll = async (): Promise<void> => {
      try {
        const answer: TrafficLightResponse = JSON.parse(await fetchApiText("semaforos", {}, 60000));
        const texts: string[] = answer.reports.map((report) => report.locationText);
        const knownPlaces: Map<string, ValidatedPlace> = await placeTrafficLightLocations(texts, false);
        if (isCancelled) return;
        const willLookUp: boolean = isLookingUp || knownPlaces.size < new Set(texts.map(normalizePlaceText)).size;
        const reports: TrafficLightReport[] = publish(answer, knownPlaces, willLookUp);
        const notifiedKeys: Set<string> | null = readNotifiedKeys();
        // Announced: not announced before in this browser, from today or last night, and not already fixed.
        const windowStart: number = notificationWindowStart(Date.now());
        const freshReports: TrafficLightReport[] = reports.filter(
          (report: TrafficLightReport) => !notifiedKeys?.has(report.key) && report.reportedAt >= windowStart && report.statusKind !== "resolved",
        );
        try {
          localStorage.setItem(NOTIFIED_STORAGE_KEY, JSON.stringify(reports.map((report: TrafficLightReport) => report.key)));
        } catch {
          // Storage blocked: the next poll may announce them again.
        }
        if (freshReports.length) onNewReportsReference.current(freshReports);
        if (!isLookingUp && knownPlaces.size < new Set(texts.map(normalizePlaceText)).size) {
          isLookingUp = true;
          try {
            const allPlaces: Map<string, ValidatedPlace> = await placeTrafficLightLocations(texts, true, (placesSoFar) => {
              if (!isCancelled) publish(answer, placesSoFar, true);
            });
            if (!isCancelled) publish(answer, allPlaces, false);
          } finally {
            isLookingUp = false;
          }
        }
      } catch (error) {
        if (!isCancelled) setState((previous: TrafficLightState) => ({ ...previous, errorMessage: error instanceof Error ? error.message : String(error) }));
      }
    };
    void poll();
    const timer: number = window.setInterval(() => void poll(), POLL_MINUTES * 60000);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [isEnabled]);

  return state;
}
