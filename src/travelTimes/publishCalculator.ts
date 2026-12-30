// Calculates the minutes to publish on each VMS sign. This is the logic of the
// "Presentacion" sheet of the "Tiempos De Viaje Formatter" workbook (columns G
// to X), ported so the travel-times drawer can show the values ready to
// publish without the workbook.
//
// Who uses it:
// - src/components/PublishList.tsx calls calculateTravelTimes once per VMS with
//   the Acyclica times the drawer already loads, and shows the published values.
// - travel-times/test/runExamples.ts checks it against the workbook's own
//   examples (live sheets and frozen reports), so any change here can be checked
//   locally with `npm test`.
//
// What the workbook does, column by column, for one VMS and one shift:
//   G  slot        the 15-minute slots of the shift (Turnosporhora table)
//   H  historic    average travel time for this VMS, weekday and slot
//   I  deviation   standard deviation for the same key
//   J  variation   average change from the previous slot to this one
//   K  latest      the most recent value for the same key
//   O  actual      the Acyclica time for this slot
//   U  estimate    previous slot's actual time multiplied by (1 + J)
//   X  published   the minutes of U plus one, kept between the VMS limits
// All times here are Excel day fractions (0.0104166 is 15 minutes), the unit
// of the workbook and its history, so results compare one to one with Excel.

// Statistics of one VMS, weekday and slot, taken from the workbook's pivot tables.
export interface SlotStatistics {
  average?: number;
  deviation?: number;
  variation?: number;
  latest?: number;
}

// summary[vmsName][weekdayName][slot], for example summary["2.1a Jackson - Comercio x Rambla"]["Martes"]["16:30"].
export type HistoricSummary = Record<string, Record<string, Record<string, SlotStatistics>>>;

// One row of the workbook's VMS table. Some signs have "N/D" instead of numbers.
export interface VmsLimit {
  vms: string;
  maximumMinutes: number | string;
  minimumMinutes: number | string;
}

// One Acyclica route as src/travelTimes/publishReference.json stores it. routeCode matches the
// column codes of the Acyclica table loaded from apps-script/TravelTimes.gs ("2.1a", "italia-hy");
// shift ("Matutino" or "Vespertino") and the limits come from the workbook's VMS table. family groups
// the signs in the list ("Ruta 2", "Av. Italia"): when one of them cannot be published the operator
// holds the whole family. hasDerivedVariation marks a route whose variation the workbook lacks and
// travel-times/tools/buildPublishReference.ts worked out from the historic averages instead.
export interface PublishRoute extends VmsLimit {
  routeCode: string;
  shift: string;
  family: string;
  hasDerivedVariation?: boolean;
}

// Shape of src/travelTimes/publishReference.json, written by travel-times/tools/buildPublishReference.ts.
export interface PublishReference {
  source: string;
  // First and last day of the travel times behind the averages, as "2026-12-04".
  historyFrom: string;
  historyThrough: string;
  errorMessage: string;
  shiftSlots: Record<string, string[]>;
  routes: PublishRoute[];
  summary: HistoricSummary;
}

export interface TravelTimeRequest {
  vms: string;
  shiftSlots: string[];
  weekday: string;
  actualTimesBySlot: Record<string, number | null | undefined>;
}

export type EstimateValue = number | typeof START_MARKER | null;

// "Inicio", the error message ("No publicar"), "" when the limits are not numbers, or null when there is not enough data yet.
export type PublishedValue = number | string | null;

export interface TravelTimeRow {
  slot: string;
  historicAverage: number | null;
  deviation: number | null;
  variation: number | null;
  latest: number | null;
  actual: number | null;
  estimate: EstimateValue;
  published: PublishedValue;
}

export const START_MARKER = "Inicio";
export const SECONDS_PER_DAY: number = 86400;

// Calculates every slot of one shift for one VMS, in shift order. It reads the
// statistics from the historic summary and the limits from the VMS table row,
// then fills each row with calculateEstimate and calculatePublishedValue.
export function calculateTravelTimes(
  request: TravelTimeRequest,
  historicSummary: HistoricSummary,
  vmsLimit: VmsLimit | null,
  errorMessage: string,
): TravelTimeRow[] {
  const statisticsBySlot: Record<string, SlotStatistics> = historicSummary[request.vms]?.[request.weekday] ?? {};
  const rows: TravelTimeRow[] = [];
  request.shiftSlots.forEach((slot: string, slotIndex: number) => {
    const statistics: SlotStatistics = statisticsBySlot[slot] ?? {};
    const actualTime: number | null | undefined = request.actualTimesBySlot[slot];
    const previousRow: TravelTimeRow | null = slotIndex > 0 ? rows[slotIndex - 1] : null;
    const estimate: EstimateValue = calculateEstimate(slotIndex, previousRow, numberOrNull(statistics.variation));
    rows.push({
      slot,
      historicAverage: numberOrNull(statistics.average),
      deviation: numberOrNull(statistics.deviation),
      variation: numberOrNull(statistics.variation),
      latest: numberOrNull(statistics.latest),
      actual: typeof actualTime === "number" ? actualTime : null,
      estimate,
      published: calculatePublishedValue(estimate, vmsLimit, errorMessage),
    });
  });
  return rows;
}

// Column U ("Estimado"). The first slot of the shift is the "Inicio" marker.
// Every later slot multiplies the previous slot's actual time by one plus this
// slot's historic variation. The workbook only calculates it when column Q of
// the previous row is filled, which needs the previous actual time and the
// previous historic average, so both are required here too.
export function calculateEstimate(slotIndex: number, previousRow: TravelTimeRow | null, variation: number | null): EstimateValue {
  if (slotIndex === 0) return START_MARKER;
  if (previousRow === null || previousRow.actual === null || previousRow.historicAverage === null || variation === null) return null;
  return previousRow.actual * (1 + variation);
}

// Column X ("Publicar"). Takes the minutes of the estimate, adds one, and
// keeps the result between the VMS minimum and maximum. When the minutes are
// already above the maximum it returns the error message ("No publicar")
// instead, like the nested IF in the workbook. When a limit is not a number
// ("N/D") Excel's comparison fails and its IFERROR gives "", so this does too.
//
// One deliberate difference from the workbook: it counts whole minutes
// (estimateMinutes) instead of Excel's MINUTE, which wraps after an hour. In
// the workbook an estimate of 1:02 reads as 2 minutes, so on "Total - Rambla -
// Entrada" (maximum 58) it would publish the 20-minute minimum instead of
// "No publicar". Below an hour, which covers every evening sign, both agree.
export function calculatePublishedValue(estimate: EstimateValue, vmsLimit: VmsLimit | null, errorMessage: string): PublishedValue {
  if (estimate === START_MARKER) return START_MARKER;
  if (typeof estimate !== "number") return null;
  if (vmsLimit === null || typeof vmsLimit.maximumMinutes !== "number" || typeof vmsLimit.minimumMinutes !== "number") return "";
  const minutes: number = estimateMinutes(estimate);
  if (minutes > vmsLimit.maximumMinutes) return errorMessage;
  if (minutes + 1 > vmsLimit.maximumMinutes) return vmsLimit.maximumMinutes;
  if (minutes + 1 < vmsLimit.minimumMinutes) return vmsLimit.minimumMinutes;
  return minutes + 1;
}

// Excel's MINUTE for a day fraction: rounded to the nearest second first, then
// the minutes within the hour. An estimate of an hour or more wraps around,
// exactly as in the workbook. Kept for the workbook checks; the published
// value uses estimateMinutes below.
export function excelMinute(dayFraction: number): number {
  return estimateMinutes(dayFraction) % 60;
}

// Whole minutes of a day fraction, rounded to the nearest second first like
// Excel: 0:16:09 -> 16, 1:02:30 -> 62.
export function estimateMinutes(dayFraction: number): number {
  const totalSeconds: number = Math.round(dayFraction * SECONDS_PER_DAY);
  return Math.floor(totalSeconds / 60);
}

// Converts an Acyclica value from the drawer's table (milliseconds) into the
// workbook's unit. Operators paste Acyclica as whole "mm:ss", so the value is
// rounded to the second first to give the same result as the paste.
export function millisecondsToDayFraction(milliseconds: number | null | undefined): number | null {
  if (milliseconds === null || milliseconds === undefined || !isFinite(milliseconds) || milliseconds <= 0) return null;
  return Math.round(milliseconds / 1000) / SECONDS_PER_DAY;
}

function numberOrNull(value: unknown): number | null {
  return typeof value === "number" && isFinite(value) ? value : null;
}
