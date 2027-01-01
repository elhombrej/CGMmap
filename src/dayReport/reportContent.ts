// What goes in the "Reporte de tránsito" document (src/components/ReportDocument.tsx): turns the day kept by Apps Script
// (apps-script/DayReport.gs) plus the traffic lights of the map into the rows of each section, and puts the operators'
// changes on top. No React and no requests here. reportWord.ts and reportPdf.ts write the result as files.
//
// Every row comes from the map or from an operator. `isIncluded` says whether a row of the map goes in by itself:
//   accidents         marked "Visto" and still active in Waze, with what they block and in which direction. Both start like
//                     the dropdowns of the incident's detail on the map (FeaturePopup.tsx) and are shared with them. One that ended leaves by itself and is only offered, marked "Se retiró", unless an operator
//                     added it by hand. Opened ones without a decision are only offered; "No ubicable" is left out
//   observations      nothing goes in by itself. Stopped vehicles are offered here, and the worst congestions that
//                     are on the map at that moment
//   traffic lights    controllers that Omnia has off or flashing at the time of the delivery, the ones marked "Apagado",
//                     and off or flashing corners of the sheet marked "Visto". The rest of the day is only offered.

import type { ControllerMark, ControllerMarkHistory, ControllerMarks, DayReportController, DayReportEdit, DayReportEvent, DayReportResponse, DayReportSection, LatitudeLongitude, PastControllerMark, WazeLineFeature } from "../../shared/types";
import type { OmniaController } from "../controllers/useControllerStatus";
import { DEFAULT_OBSTRUCTION, DIRECTION_OPTIONS, LANE_OBSTRUCTIONS, defaultReportChoices, directionFromHeading, type ReportChoices } from "../events/eventReportRow";
import { distanceMeters } from "../map/geometry";
import type { StreetLocation } from "../geocoding/streetLookup";
import { SAME_INCIDENT_METERS } from "../trafficLights/incidentSources";
import type { TrafficLightGroup, TrafficLightReport } from "../trafficLights/useTrafficLightReports";
import { INCIDENT_GAP_MILLISECONDS, isSamePlace } from "../waze/eventGroups";
import { BLOCKED_LEVEL, describeLine } from "../waze/useSlowTrafficNotices";

const MINUTE_MILLISECONDS: number = 60000;
// Uruguay is UTC-3 all year.
const MONTEVIDEO_OFFSET_MILLISECONDS: number = -3 * 3600000;

// ---- The two deliveries of the day ----

export type DeliveryName = "16:45" | "17:30";

export interface Delivery {
  name: DeliveryName;
  // Minutes after midnight: when it is delivered, and until when it can still be opened.
  minute: number;
  lastMinute: number;
}

export const DELIVERIES: Delivery[] = [
  { name: "16:45", minute: 16 * 60 + 45, lastMinute: 17 * 60 },
  { name: "17:30", minute: 17 * 60 + 30, lastMinute: 24 * 60 },
];

export function dayStartOf(now: number): number {
  const shifted: number = now + MONTEVIDEO_OFFSET_MILLISECONDS;
  return shifted - (shifted % (24 * 3600000)) - MONTEVIDEO_OFFSET_MILLISECONDS;
}

export function isDeliveryOpen(delivery: Delivery, now: number): boolean {
  return now < dayStartOf(now) + delivery.lastMinute * MINUTE_MILLISECONDS;
}

// The one to work on now: the first that can still be opened.
export function currentDelivery(now: number): Delivery {
  return DELIVERIES.find((delivery: Delivery) => isDeliveryOpen(delivery, now)) ?? DELIVERIES[DELIVERIES.length - 1];
}

export function deliveryTime(delivery: Delivery, now: number): number {
  return dayStartOf(now) + delivery.minute * MINUTE_MILLISECONDS;
}

// "16:32", Montevideo time.
export function clockLabel(timestamp: number): string {
  return new Date(timestamp + MONTEVIDEO_OFFSET_MILLISECONDS).toISOString().slice(11, 16);
}

// "2026-12-29" -> "29/12/2026".
export function formatReportDate(day: string): string {
  return day.split("-").reverse().join("/");
}

// ---- Travel times ----

// The six rows of the table, in the document's order. `code` is the route in ?src=ttreport (TT_REPORT_ROUTES).
export interface TravelRoute {
  code: string;
  direction: string;
  road: string;
  from: string;
  to: string;
}

export const TRAVEL_ROUTES: TravelRoute[] = [
  { code: "Rambla", direction: "Al Este", road: "Rambla", from: "Ciudad Vieja", to: "Puente Carrasco" },
  { code: "Av Italia", direction: "Al Este", road: "Av. Italia", from: "Tres Cruces", to: "Puente Carrasco" },
  { code: "8 de Oct", direction: "Al Norte", road: "8 de octubre", from: "Tres Cruces", to: "Intercambiador Belloni" },
  { code: "Gral Flores", direction: "Al Norte", road: "Gral. Flores", from: "Palacio Legislativo", to: "Hipódromo" },
  { code: "6.2", direction: "Al Oeste", road: "Agraciada / Garzón", from: "Palacio Legislativo", to: "Colón" },
  { code: "6.3", direction: "Al Oeste", road: "Agraciada / Carlos María Ramírez", from: "Palacio Legislativo", to: "Cerro" },
];

// The part of the answer of ?src=ttreport that the document uses.
export interface TravelTimesAnswer {
  firstMinute: number;
  minuteCount: number;
  columns: Array<{ code: string; values: Array<number | null>; error?: string }>;
}

// Whole minutes per route code, from the newest minute that has a value; the same rounding as the "Tiempos" tab.
export function minutesByRoute(answer: TravelTimesAnswer): Map<string, string> {
  return new Map(
    answer.columns.flatMap((column): Array<[string, string]> => {
      const newest: number | null | undefined = [...column.values].reverse().find((value: number | null) => value !== null);
      return typeof newest === "number" ? [[column.code, String(Math.round(Math.round(newest / 1000) / 60))]] : [];
    }),
  );
}

// ---- Rows ----

export type RowSection = Exclude<DayReportSection, "travelTimes">;

// One thing the map knows that can be a row. In "observations" the whole line is `place`.
export interface ReportCandidate {
  key: string;
  section: RowSection;
  place: string;
  detail: string;
  // Where it comes from, shown to the operator and never written in the document.
  source: string;
  isIncluded: boolean;
  startedAt: number;
  // When the incident left Waze, or null while it is active and for what does not come from Waze.
  endedAt: number | null;
}

// One row of the document. `isCustom` rows were written by an operator and have no candidate behind them.
export interface ReportRow {
  key: string;
  place: string;
  detail: string;
  isCustom: boolean;
}

// The choices of "Motivo": why the lights are off, which neither Omnia nor the sheet knows, so an operator picks it or
// writes another one.
export const REASON_OPTIONS: string[] = ["UTE", "Falla de Antel", "Hurto de cables", "Siniestrado", "Corte programado", "Problema de cableado"];

// "Afectación" of an accident is one sentence, "Obstruye 2 carriles al Norte", made of the two dropdowns that the map and
// the document share. Only the sentence is stored (DayReportEdit.detail), so the files write it as it is.
export const NO_OBSTRUCTION: string = "Sin afectación";

// How each choice of "Tipo de obstrucción" (OBSTRUCTION_OPTIONS) starts the sentence, in the order of the list.
export const OBSTRUCTION_SENTENCES: Record<string, string> = {
  "Carril": "Obstruye 1 carril",
  "Dos carriles": "Obstruye 2 carriles",
  "Media calzada": "Obstruye media calzada",
  "Corte total": "Corte total",
  "Intersección": "Obstruye la intersección",
  "Dársena de giro": "Obstruye la dársena de giro",
  "Tránsito enlentecido": "Tránsito enlentecido",
  [NO_OBSTRUCTION]: NO_OBSTRUCTION,
};

// "Norte" -> "al Norte"; "Sur y Norte" -> "al Sur y al Norte".
export function towards(direction: string): string {
  return `al ${direction.replace(" y ", " y al ")}`;
}

export function affectationDetail({ obstruction, direction }: ReportChoices): string {
  const sentence: string | undefined = OBSTRUCTION_SENTENCES[obstruction];
  if (!sentence) return direction ? `Dirección ${direction}` : "";
  return direction && obstruction !== NO_OBSTRUCTION ? `${sentence} ${towards(direction)}` : sentence;
}

// "obstruye 2 carriles al Norte", to go on with a sentence about the incident; empty when it does not block lanes.
export function laneSentence(choices: ReportChoices): string {
  return LANE_OBSTRUCTIONS.includes(choices.obstruction) ? affectationDetail(choices).replace("Obstruye", "obstruye") : "";
}

// The line of a stopped vehicle in "Observaciones": "Vehículo detenido en A y B, obstruye 1 carril al Norte".
export function stoppedVehicleLine(place: string, choices: ReportChoices): string {
  const ending: string = laneSentence(choices) || (choices.direction ? `dirección ${choices.direction}` : "");
  return `Vehículo detenido en ${place}${ending ? `, ${ending}` : ""}`;
}

// Every sentence the dropdowns can make, to go back from a stored one to its two choices.
const CHOICES_BY_DETAIL: Map<string, ReportChoices> = new Map(
  ["", ...Object.keys(OBSTRUCTION_SENTENCES)].flatMap((obstruction: string) =>
    ["", ...DIRECTION_OPTIONS]
      .filter((direction: string) => !direction || obstruction !== NO_OBSTRUCTION)
      .map((direction: string): [string, ReportChoices] => [affectationDetail({ obstruction, direction }), { obstruction, direction }]),
  ),
);

// Undefined for a sentence that the dropdowns cannot make.
export function affectationChoices(detail: string): ReportChoices | undefined {
  return CHOICES_BY_DETAIL.get(detail);
}

// Whether "Afectación" is incomplete without a direction: the document then shows the direction in red and counts it in
// "falta elegir".
export function needsDirection(obstruction: string): boolean {
  return obstruction !== NO_OBSTRUCTION;
}

export function isAffectationMissing(detail: string): boolean {
  const choices: ReportChoices | undefined = affectationChoices(detail);
  return choices !== undefined && (!choices.obstruction || (!choices.direction && needsDirection(choices.obstruction)));
}

// How many congestions are offered, the worst first: each one needs its corners looked up.
const OFFERED_JAMS: number = 15;

// The congestions of the map to offer: the blocked streets first, then the longest delays.
export function worstJams(lines: WazeLineFeature[]): WazeLineFeature[] {
  return lines
    .filter((line: WazeLineFeature) => line.jam && line.coordinates.length > 0)
    .sort((first: WazeLineFeature, second: WazeLineFeature) => second.jam!.level - first.jam!.level || second.jam!.delaySeconds - first.jam!.delaySeconds)
    .slice(0, OFFERED_JAMS);
}

export function middleOfLine(line: WazeLineFeature): LatitudeLongitude {
  return line.coordinates[Math.floor(line.coordinates.length / 2)];
}

function jamCandidates(jams: WazeLineFeature[], locationOf: (coordinates: LatitudeLongitude, street: string) => StreetLocation | null): ReportCandidate[] {
  return jams.map((line: WazeLineFeature): ReportCandidate => {
    const { direction } = defaultReportChoices({ line });
    return {
      key: lineRowKey(line.identifier),
      section: "observations",
      place: `${line.jam!.level >= BLOCKED_LEVEL ? "Tránsito cortado" : "Tránsito enlentecido"} en ${describePlace(locationOf(middleOfLine(line), line.street), line.street)}${direction ? `, dirección ${direction}` : ""}`,
      detail: "",
      source: `Congestión · ${describeLine(line.jam!)}`,
      isIncluded: false,
      startedAt: line.publishedAt,
      endedAt: null,
    };
  });
}

// The keys of the rows that come from the map. Apps Script only takes letters, digits and a few signs in them.
export function eventRowKey(identifier: string): string {
  return `event:${identifier.replace(/[^\w.,-]/g, "-")}`;
}
function lineRowKey(identifier: string): string {
  return `line:${identifier.replace(/[^\w.,-]/g, "-")}`;
}

// Omnia's statuses that mean off or flashing, in the operators' words. The partial ones are only offered.
const DOWN_STATUSES: Record<string, { label: string; isWhole: boolean }> = {
  oscuro: { label: "Apagado", isWhole: true },
  intermitente: { label: "Intermitente", isWhole: true },
  "partial dark": { label: "Apagado parcial", isWhole: false },
  "partial flash": { label: "Intermitente parcial", isWhole: false },
};

export function downStatusOf(status: string): { label: string; isWhole: boolean } | undefined {
  return DOWN_STATUSES[status.trim().toLowerCase()];
}

// "Avenida Italia y Luis Causa", or "A entre B y C". Waze's street alone while the corners are unknown.
export function describePlace(location: StreetLocation | null, wazeStreet: string): string {
  const street: string = location?.streetName || wazeStreet;
  if (!location?.crossStreetBefore) return street || "Sin calle";
  return location.crossStreetAfter ? `${street} entre ${location.crossStreetBefore} y ${location.crossStreetAfter}` : `${street} y ${location.crossStreetBefore}`;
}

interface IncidentGroup {
  // The identifiers of its reports, the first one first.
  keys: string[];
  first: DayReportEvent;
  members: DayReportEvent[];
}

// Reports of the same kind and place are one incident, like on the map, until it is over.
function groupIncidents(events: Record<string, DayReportEvent>, now: number): IncidentGroup[] {
  const groups: IncidentGroup[] = [];
  Object.entries(events)
    .sort(([, first], [, second]) => first.startedAt - second.startedAt)
    .forEach(([key, event]: [string, DayReportEvent]) => {
      const group: IncidentGroup | undefined = groups.find(
        ({ first, members }: IncidentGroup) =>
          first.kind === event.kind && members.some((member: DayReportEvent) => event.startedAt - (member.endedAt ?? now) <= (member.isSolved ? 0 : INCIDENT_GAP_MILLISECONDS) && isSamePlace(member, event)),
      );
      if (group) {
        group.members.push(event);
        group.keys.push(key);
      } else groups.push({ keys: [key], first: event, members: [event] });
    });
  return groups;
}

// The document is still being corrected and sent for a while after its hour: what ends meanwhile leaves it too. Past that
// it stays as it was delivered.
const ENDS_COUNT_AFTER_DELIVERY_MILLISECONDS: number = 30 * 60000;

// When the incident ended, or null while any of its reports is active or if it ended after `lastEnd`. `ends` is what
// the map knows now, by row key, with null for active: the day only has the reports someone opened, another one can keep
// the incident going, and a "Retirado" reaches the map first.
function incidentEnd({ keys, members }: IncidentGroup, ends: Map<string, number | null>, lastEnd: number): number | null {
  if (keys.some((key: string) => ends.get(eventRowKey(key)) === null)) return null;
  const endedAt: number = Math.max(...members.map((member: DayReportEvent, index: number) => member.endedAt ?? ends.get(eventRowKey(keys[index])) ?? Infinity));
  return endedAt <= lastEnd ? endedAt : null;
}

// The events whose corners the document needs, so the component can look them up.
export function eventPlaces(events: Record<string, DayReportEvent>): Array<{ coordinates: LatitudeLongitude; street: string }> {
  return Object.values(events).map(({ coordinates, street }: DayReportEvent) => ({ coordinates, street }));
}

function incidentCandidates(report: DayReportResponse, locationOf: (coordinates: LatitudeLongitude, street: string) => StreetLocation | null, ends: Map<string, number | null>, lastEnd: number, now: number): ReportCandidate[] {
  return groupIncidents(report.events, now).flatMap((group: IncidentGroup): ReportCandidate[] => {
    const { keys, first, members } = group;
    const endedAt: number | null = incidentEnd(group, ends, lastEnd);
    const review = members.flatMap((member: DayReportEvent) => (member.review ? [member.review] : [])).sort((one, other) => other.reviewedAt - one.reviewedAt)[0];
    if (review?.status === "not_found") return [];
    const openedBy: string = members.find((member: DayReportEvent) => member.openedBy)?.openedBy ?? "";
    const comment: string = members.find((member: DayReportEvent) => member.comment)?.comment ?? "";
    const place: string = describePlace(locationOf(first.coordinates, first.street), first.street);
    const isAccident: boolean = first.kind === "accident";
    const choices: ReportChoices = { obstruction: DEFAULT_OBSTRUCTION, direction: directionFromHeading(members.find((member: DayReportEvent) => typeof member.heading === "number")?.heading ?? null) };
    return [{
      // An older report of the incident can be opened later and become the first: a row already changed keeps its name.
      key: keys.map(eventRowKey).find((key: string) => report.edits[key]) ?? eventRowKey(keys[0]),
      section: isAccident ? "accidents" : "observations",
      place: isAccident ? place : stoppedVehicleLine(place, choices),
      detail: isAccident ? affectationDetail(choices) : "",
      source: [clockLabel(first.startedAt), first.label, review ? `Visto por ${review.reviewerName}` : `Abierto por ${openedBy}, sin marcar`, comment].filter(Boolean).join(" · "),
      isIncluded: isAccident && Boolean(review) && endedAt === null,
      startedAt: first.startedAt,
      endedAt,
    }];
  });
}

export interface TrafficLightInputs {
  // Omnia's controllers as this browser reads them; empty without the CGM Conector.
  controllers: OmniaController[];
  marks: ControllerMarks;
  markHistory: ControllerMarkHistory;
  groups: TrafficLightGroup[];
}

// The marks as they were at the hour of the delivery: a controller that came back at 16:50 lost its mark, which still
// counts for the document of 16:45.
function marksAtCutoff(marks: ControllerMarks, markHistory: ControllerMarkHistory, cutoff: number): ControllerMarks {
  const result: ControllerMarks = { ...marks };
  Object.entries(markHistory).forEach(([identifier, pastMarks]: [string, PastControllerMark[]]) => {
    const markThen: PastControllerMark | undefined = pastMarks.find((pastMark: PastControllerMark) => pastMark.markedAt <= cutoff && pastMark.clearedAt > cutoff);
    if (markThen) result[identifier] = markThen;
  });
  return result;
}

const SHEET_DOWN_PATTERN: RegExp = /apagad|intermit|flash|sin luz|sin energ/i;

function trafficLightCandidates(report: DayReportResponse, { controllers, marks: currentMarks, markHistory, groups }: TrafficLightInputs, cutoff: number, dayStart: number): ReportCandidate[] {
  const marks: ControllerMarks = marksAtCutoff(currentMarks, markHistory, cutoff);
  const liveByIdentifier: Map<string, OmniaController> = new Map(controllers.map((controller: OmniaController) => [controller.identifier, controller]));
  // The day's list, plus what this browser sees down right now and has not reached the list yet.
  const down: Record<string, DayReportController> = { ...report.controllers };
  controllers.forEach((controller: OmniaController) => {
    if (!downStatusOf(controller.status) || (down[controller.identifier] && !down[controller.identifier].until)) return;
    down[controller.identifier] = { number: controller.shortNumber, corner: controller.intersection, status: controller.status, since: controller.alarmSince ?? report.serverTime, until: null };
  });
  // Marked "Apagado" by an operator, whatever Omnia says. An older mark on a controller that works again does not count.
  Object.entries(marks).forEach(([identifier, mark]: [string, ControllerMark]) => {
    const live: OmniaController | undefined = liveByIdentifier.get(identifier);
    if (mark.state !== "off" || down[identifier] || !live || (mark.markedAt < dayStart && !live.isAlarm)) return;
    down[identifier] = { number: live.shortNumber, corner: live.intersection, status: "Oscuro", since: mark.markedAt, until: null };
  });

  const candidates: ReportCandidate[] = Object.entries(down).flatMap(([identifier, controller]: [string, DayReportController]): ReportCandidate[] => {
    const status = downStatusOf(controller.status);
    if (!status || controller.since > cutoff) return [];
    const mark: ControllerMark | undefined = marks[identifier];
    const isMarkedOn: boolean = mark?.state === "on" && mark.markedAt >= controller.since;
    const isMarkedOff: boolean = mark?.state === "off" && mark.markedAt >= dayStart;
    // Compared with the hour of the delivery: one that came back at 16:50 was still down at 16:45.
    const wasDownAtCutoff: boolean = controller.until === null || controller.until > cutoff;
    const span: string = controller.until ? `de ${clockLabel(controller.since)} a ${clockLabel(controller.until)}, ya volvió` : `desde ${clockLabel(controller.since)}`;
    return [{
      key: `controller:${identifier}`,
      section: "trafficLights",
      place: controller.corner,
      detail: "",
      source: [`Controlador ${controller.number}`, `${status.label.toLowerCase()} ${span}`, isMarkedOn ? `marcado encendido por ${mark.userName}` : isMarkedOff ? `marcado apagado por ${mark.userName}` : ""].filter(Boolean).join(" · "),
      isIncluded: isMarkedOff || (status.isWhole && wasDownAtCutoff && !isMarkedOn),
      startedAt: controller.since,
      endedAt: null,
    }];
  });

  const pointsOfDown: LatitudeLongitude[] = controllers.filter((controller: OmniaController) => down[controller.identifier]).map((controller: OmniaController) => controller.coordinates);
  groups.forEach((group: TrafficLightGroup) => {
    const reports: TrafficLightReport[] = group.reports.filter((sheetReport: TrafficLightReport) => sheetReport.statusKind !== "resolved" && sheetReport.reportedAt >= dayStart && sheetReport.reportedAt <= cutoff);
    // A corner whose controller is already a row is the same fault.
    if (!reports.length || pointsOfDown.some((point: LatitudeLongitude) => distanceMeters(point, group.coordinates) <= SAME_INCIDENT_METERS)) return;
    const newest: TrafficLightReport = reports[0];
    const seen = reports.find((sheetReport: TrafficLightReport) => sheetReport.seen)?.seen;
    candidates.push({
      key: `sheet:${group.identifier}`,
      section: "trafficLights",
      place: group.place.label || newest.locationText,
      // "Apagado" or "Intermitente" is the state, not the reason.
      detail: SHEET_DOWN_PATTERN.test(newest.reason) ? "" : newest.reason,
      source: [`Planilla ${clockLabel(newest.reportedAt)}`, newest.reason, seen ? `Visto por ${seen.by}` : "sin confirmar"].filter(Boolean).join(" · "),
      isIncluded: Boolean(seen) && SHEET_DOWN_PATTERN.test(newest.reason),
      startedAt: newest.reportedAt,
      endedAt: null,
    });
  });
  return candidates;
}

// Everything the map offers for a delivery: what started before its hour, oldest first.
export function buildCandidates(
  report: DayReportResponse,
  trafficLights: TrafficLightInputs,
  jams: WazeLineFeature[],
  locationOf: (coordinates: LatitudeLongitude, street: string) => StreetLocation | null,
  ends: Map<string, number | null>,
  delivery: Delivery,
  now: number,
): ReportCandidate[] {
  const cutoff: number = Math.min(now, deliveryTime(delivery, now));
  const ofTheDay: ReportCandidate[] = [...trafficLightCandidates(report, trafficLights, cutoff, dayStartOf(now)), ...incidentCandidates(report, locationOf, ends, deliveryTime(delivery, now) + ENDS_COUNT_AFTER_DELIVERY_MILLISECONDS, now)]
    .filter((candidate: ReportCandidate) => candidate.startedAt <= cutoff)
    .sort((first: ReportCandidate, second: ReportCandidate) => first.startedAt - second.startedAt);
  // After the incidents, and in their own order.
  return [...ofTheDay, ...jamCandidates(jams, locationOf).filter((candidate: ReportCandidate) => candidate.startedAt <= cutoff)];
}

export interface SectionRows {
  rows: ReportRow[];
  // What the map has and the document does not, to add with a click; what already ended goes last.
  offered: ReportCandidate[];
}

// One section with the operators' changes on top. A row someone added stays even when the map forgets it.
export function applyEdits(section: RowSection, candidates: ReportCandidate[], edits: Record<string, DayReportEdit>): SectionRows {
  const rows: ReportRow[] = [];
  const offered: ReportCandidate[] = [];
  // Of every section: a row added as a stopped vehicle that an operator changed to an accident is in "Siniestros" now.
  const known: Set<string> = new Set(candidates.map((candidate: ReportCandidate) => candidate.key));
  candidates.filter((candidate: ReportCandidate) => candidate.section === section).forEach((candidate: ReportCandidate) => {
    const ownEdit: DayReportEdit | undefined = edits[candidate.key];
    // What was written for the other section does not fit in this one; whether the row is in or out does.
    const edit: DayReportEdit | undefined = ownEdit && ownEdit.section !== section ? { state: ownEdit.state, section } : ownEdit;
    const isShown: boolean = edit?.state === "added" || (candidate.isIncluded && edit?.state !== "removed");
    if (isShown) rows.push({ key: candidate.key, place: edit?.place ?? candidate.place, detail: edit?.detail ?? candidate.detail, isCustom: false });
    // A corrected row that ended is offered with the operator's words.
    else offered.push({ ...candidate, place: edit?.place ?? candidate.place, detail: edit?.detail ?? candidate.detail });
  });
  Object.entries(edits)
    .filter(([key, edit]: [string, DayReportEdit]) => edit.section === section && edit.state === "added" && !known.has(key))
    .sort(([firstKey], [secondKey]) => firstKey.localeCompare(secondKey))
    .forEach(([key, edit]: [string, DayReportEdit]) => rows.push({ key, place: edit.place ?? "", detail: edit.detail ?? "", isCustom: true }));
  offered.sort((first: ReportCandidate, second: ReportCandidate) => Number(first.endedAt !== null) - Number(second.endedAt !== null));
  return { rows, offered };
}

// ---- The finished document, as the files need it ----

export interface ReportDocumentContent {
  date: string;
  time: string;
  // In the order of TRAVEL_ROUTES; "-" without a value.
  travelMinutes: string[];
  trafficLights: Array<[string, string]>;
  accidents: Array<[string, string]>;
  observations: string[];
}

// "Reporte de transito - TARDE 29-12-2026 16-45", like the file the operators send today.
export function reportFileName(content: ReportDocumentContent): string {
  return `Reporte de transito - TARDE ${content.date.replace(/\//g, "-")} ${content.time.replace(":", "-")}`;
}
