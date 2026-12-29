// Traffic-light reports from the public intake sheet, for the "Semáforos" layer. Polls Apps Script
// (?src=semaforos, apps-script/TrafficLights.gs) every POLL_MILLISECONDS, even with the map layer off (notices always arrive), places each typed
// location on the map (placeValidation.ts), groups the reports of the same corner, and calls `onNewReports`
// with the reports it has not seen before (only today's and last night's, and never the ones already solved),
// so src/App.tsx can show a toast, play the sound and send a browser notice. The reports already notified are remembered in localStorage, so a reload does not repeat them.
// Only rows with an empty status cell count: a row with anything there is left out of all of this on the next poll.
// MapView draws `groups`; the Sidebar lists `unplaced` with a link to fix each cell. Whether a report is still
// open is decided in resolution.ts; operator marks (solved, removed) are kept in localStorage and shared
// through Apps Script (apps-script/TrafficLights.gs). The sheet itself is never written.

import { useCallback, useEffect, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { fetchApiText, postApiJson } from "../api";
import { normalizePlaceText, placeTrafficLightLocations, type ValidatedPlace } from "./placeValidation";
import { WAZE_FAULT_KEY_PREFIX } from "./incidentSources";
import { classifyStatus, isAnswered, mergeMarks, parseFixTime, type TrafficLightMarks, type TrafficLightMarkState, type TrafficLightStatusKind } from "./resolution";

// The Google Sheet the reports are typed into (TL_SHEET_ID in apps-script/TrafficLights.gs). The sidebar's
// "Semáforos" options open it in a new tab.
export const TRAFFIC_LIGHT_SHEET_URL: string = "https://docs.google.com/spreadsheets/d/1xi3EnM3cn1gVgeW-dErr05r7ayNTgDb7l-jRSnp49-Q/edit#gid=0";

export type { TrafficLightStatusKind } from "./resolution";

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
  // Operator marks shared by everyone (missing while the published script predates them).
  marks?: TrafficLightMarks;
}

export interface TrafficLightReport extends RawTrafficLightReport {
  statusKind: TrafficLightStatusKind;
  // Why the report counts as solved although its sheet row is not updated yet; "" otherwise.
  solvedNote: string;
  // null while the address service has not answered for this text yet (tried again on the next poll).
  place: ValidatedPlace | null;
  // Opens the sheet on this row's "Ubicación" cell, to correct it by hand.
  cellUrl: string;
  // Who marked it "Visto" and when (null when nobody did, or when a later decision replaced it).
  seen: { by: string; at: number } | null;
}

// Every unanswered report of one corner, newest first. The newest open report decides the state of the pin; none open means green.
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
  // Today's and last night's reports whose sheet row is not answered, newest first, for the alerts drawer. They
  // stay listed (green) when solved here, until the sheet is updated or an operator removes them.
  recentOpenReports: TrafficLightReport[];
  // Reports of the last 7 days removed by an operator, so they can be brought back.
  removedKeys: string[];
  // Keys (wazeFaultMarkKey) of the Waze traffic-light faults an operator removed from the map.
  removedWazeFaultKeys: string[];
  unplaced: TrafficLightReport[];
  sheetUrl: string;
  // True while new places are being looked up. A report without a place while this is false means the
  // address service did not answer the last attempt (it is tried again on the next poll).
  isLookingUpPlaces: boolean;
  loadedAt: number | null;
  errorMessage: string;
}

// An answered row must leave the map quickly: this plus TL_CACHE_SECONDS (apps-script/TrafficLights.gs) is the longest wait.
const POLL_MILLISECONDS: number = 30000;
// The same unanswered places are asked to the address service again only after this long: a text gets few tries
// (MAXIMUM_LOOKUP_ATTEMPTS in placeValidation.ts), and they must outlast a short failure of the service.
const LOOKUP_RETRY_MILLISECONDS: number = 3 * 60000;
const NOTIFIED_STORAGE_KEY: string = "cgm-traffic-light-notified-v1";
const MARKS_STORAGE_KEY: string = "cgm-traffic-light-marks-v1";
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
// The corner a place belongs to (points closer than about 11 m count as the same corner). The alerts drawer
// uses it to open the right pin for a report.
export function trafficLightGroupIdentifier(coordinates: LatitudeLongitude): string {
  return `${coordinates[0].toFixed(4)},${coordinates[1].toFixed(4)}`;
}

// "05/12 17:11" in Montevideo time.
function formatDayAndTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString("es-UY", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "America/Montevideo" });
}

// Applies the corner's latest fix and the operator marks to the reports as the sheet describes them.
// Removed reports keep `isRemoved` so the caller can leave them out.
function resolveReports(reports: TrafficLightReport[], marks: TrafficLightMarks): Array<TrafficLightReport & { isRemoved: boolean }> {
  const fixedUntil: Map<string, number> = new Map();
  reports.forEach((report: TrafficLightReport) => {
    if (report.statusKind !== "resolved" || !report.place?.coordinates) return;
    const identifier: string = trafficLightGroupIdentifier(report.place.coordinates);
    fixedUntil.set(identifier, Math.max(fixedUntil.get(identifier) ?? 0, parseFixTime(report.status, report.reportedAt)));
  });
  return reports.map((report: TrafficLightReport) => {
    const mark = marks[report.key];
    const isRemoved: boolean = mark?.state === "hidden";
    // "Visto" leaves the report open; it only records who is on it.
    if (mark?.state === "seen") report = { ...report, seen: { by: mark.by, at: mark.at } };
    if (report.statusKind === "resolved" || mark?.state === "open") return { ...report, isRemoved };
    if (mark?.state === "solved") {
      return { ...report, isRemoved, statusKind: "resolved", solvedNote: `Marcado solucionado${mark.by ? ` por ${mark.by}` : ""} · ${formatDayAndTime(mark.at)}` };
    }
    const fixedAt: number = report.place?.coordinates ? fixedUntil.get(trafficLightGroupIdentifier(report.place.coordinates)) ?? 0 : 0;
    if (fixedAt >= report.reportedAt) return { ...report, isRemoved, statusKind: "resolved", solvedNote: `Arreglo en este cruce · ${formatDayAndTime(fixedAt)}` };
    return { ...report, isRemoved };
  });
}

function readStoredMarks(): TrafficLightMarks {
  try {
    return JSON.parse(localStorage.getItem(MARKS_STORAGE_KEY) || "{}") as TrafficLightMarks;
  } catch {
    return {};
  }
}

// Groups placed reports by corner (trafficLightGroupIdentifier).
function groupReports(reports: TrafficLightReport[]): TrafficLightGroup[] {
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
      const newestOpen: TrafficLightReport | undefined = reportsNewestFirst.find((report) => report.statusKind !== "resolved");
      return { ...group, place, reports: reportsNewestFirst, statusKind: newestOpen?.statusKind ?? "resolved", latestAt: reportsNewestFirst[0].reportedAt };
    })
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
// `markReports` records an operator decision and resolves to false when it could only be saved in this browser.
export function useTrafficLightReports(
  isEnabled: boolean,
  userName: string,
  onNewReports: (reports: TrafficLightReport[]) => void,
): TrafficLightState & { markReports: (keys: string[], state: TrafficLightMarkState) => Promise<boolean> } {
  const [state, setState] = useState<TrafficLightState>({ groups: [], recentOpenReports: [], removedKeys: [], removedWazeFaultKeys: [], unplaced: [], sheetUrl: "", isLookingUpPlaces: false, loadedAt: null, errorMessage: "" });
  const onNewReportsReference = useRef(onNewReports);
  onNewReportsReference.current = onNewReports;
  const marksReference = useRef<TrafficLightMarks>(readStoredMarks());
  // Redraws from the last answer, so a mark shows at once instead of on the next poll.
  const redrawReference = useRef<() => void>(() => undefined);

  const markReports = useCallback(
    async (keys: string[], markState: TrafficLightMarkState): Promise<boolean> => {
      const at: number = Date.now();
      const changes: TrafficLightMarks = Object.fromEntries(keys.map((key: string) => [key, { state: markState, at, by: userName }]));
      marksReference.current = mergeMarks(marksReference.current, changes);
      try {
        localStorage.setItem(MARKS_STORAGE_KEY, JSON.stringify(marksReference.current));
      } catch {
        // Storage blocked: the mark lasts until the page is reloaded.
      }
      redrawReference.current();
      try {
        const answer = await postApiJson<{ error?: string }>({ action: "trafficLightMark", keys, state: markState, userName });
        return !answer.error;
      } catch {
        return false;
      }
    },
    [userName],
  );

  useEffect(() => {
    if (!isEnabled) return;
    let isCancelled: boolean = false;
    // True while new places are being looked up, so a slow round is not started twice by the next poll.
    let isLookingUp: boolean = false;
    // The places asked for in the last round and when it started (LOOKUP_RETRY_MILLISECONDS).
    let lastLookUp: { missingTexts: string; at: number } = { missingTexts: "", at: 0 };
    // The newest answer and every place known so far. A slow round of look-ups draws with these, not with the
    // answer it started from, so it cannot bring back a pin that a later poll already removed.
    let latestAnswer: TrafficLightResponse | null = null;
    const knownPlaces: Map<string, ValidatedPlace> = new Map();
    // Builds the state from the newest answer and the places known so far.
    const publish = (answer: TrafficLightResponse, newPlaces: Map<string, ValidatedPlace>, isLookingUpPlaces: boolean): TrafficLightReport[] => {
      newPlaces.forEach((place: ValidatedPlace, key: string) => knownPlaces.set(key, place));
      const sheetUrl: string = `https://docs.google.com/spreadsheets/d/${answer.sheetId}/edit#gid=${answer.sheetGid}`;
      const now: number = Date.now();
      const sheetReports: TrafficLightReport[] = answer.reports.map((report: RawTrafficLightReport) => {
        const place: ValidatedPlace | null = knownPlaces.get(normalizePlaceText(report.locationText)) ?? null;
        return { ...report, statusKind: classifyStatus(report.status), solvedNote: "", place, cellUrl: `${sheetUrl}&range=E${report.row}`, seen: null };
      });
      marksReference.current = mergeMarks(marksReference.current, answer.marks ?? {});
      const resolved = resolveReports(sheetReports, marksReference.current);
      // Answered rows are left out only here: resolveReports still needs their fix times.
      const reports: TrafficLightReport[] = resolved.filter((report) => !report.isRemoved && !isAnswered(report.status));
      redrawReference.current = () => {
        if (!isCancelled) publish(answer, knownPlaces, isLookingUpPlaces);
      };
      const windowStart: number = notificationWindowStart(now);
      setState({
        groups: groupReports(reports),
        recentOpenReports: reports.filter((report: TrafficLightReport) => report.reportedAt >= windowStart),
        removedKeys: resolved.filter((report) => report.isRemoved).map((report) => report.key),
        removedWazeFaultKeys: Object.entries(marksReference.current).filter(([key, mark]) => key.startsWith(WAZE_FAULT_KEY_PREFIX) && mark.state === "hidden").map(([key]) => key),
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
        if (isCancelled || (latestAnswer && answer.generatedAt < latestAnswer.generatedAt)) return;
        latestAnswer = answer;
        const texts: string[] = answer.reports.map((report) => report.locationText);
        const storedPlaces: Map<string, ValidatedPlace> = await placeTrafficLightLocations(texts, false);
        if (isCancelled) return;
        const missingTexts: string = [...new Set(texts.map(normalizePlaceText))].filter((key: string) => !storedPlaces.has(key)).sort().join("|");
        const shouldLookUp: boolean =
          !isLookingUp && missingTexts !== "" && (missingTexts !== lastLookUp.missingTexts || Date.now() - lastLookUp.at >= LOOKUP_RETRY_MILLISECONDS);
        const reports: TrafficLightReport[] = publish(answer, storedPlaces, isLookingUp || shouldLookUp);
        const notifiedKeys: Set<string> | null = readNotifiedKeys();
        // Announced: not announced before in this browser, from today or last night, and not already fixed.
        const windowStart: number = notificationWindowStart(Date.now());
        // Corners someone marked "Visto" while still open: one more report there is not announced again.
        const seenCorners: Set<string> = new Set(
          reports
            .filter((report: TrafficLightReport) => report.seen && report.statusKind !== "resolved" && report.place?.coordinates)
            .map((report: TrafficLightReport) => trafficLightGroupIdentifier(report.place!.coordinates!)),
        );
        const freshReports: TrafficLightReport[] = reports.filter(
          (report: TrafficLightReport) =>
            !notifiedKeys?.has(report.key) &&
            report.reportedAt >= windowStart &&
            report.statusKind !== "resolved" &&
            !(report.place?.coordinates && seenCorners.has(trafficLightGroupIdentifier(report.place.coordinates))),
        );
        try {
          localStorage.setItem(NOTIFIED_STORAGE_KEY, JSON.stringify(reports.map((report: TrafficLightReport) => report.key)));
        } catch {
          // Storage blocked: the next poll may announce them again.
        }
        if (freshReports.length) onNewReportsReference.current(freshReports);
        if (shouldLookUp) {
          isLookingUp = true;
          lastLookUp = { missingTexts, at: Date.now() };
          try {
            const allPlaces: Map<string, ValidatedPlace> = await placeTrafficLightLocations(texts, true, (placesSoFar) => {
              if (!isCancelled) publish(latestAnswer ?? answer, placesSoFar, true);
            });
            if (!isCancelled) publish(latestAnswer ?? answer, allPlaces, false);
          } finally {
            isLookingUp = false;
          }
        }
      } catch (error) {
        if (!isCancelled) setState((previous: TrafficLightState) => ({ ...previous, errorMessage: error instanceof Error ? error.message : String(error) }));
      }
    };
    void poll();
    const timer: number = window.setInterval(() => void poll(), POLL_MILLISECONDS);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [isEnabled]);

  return { ...state, markReports };
}
