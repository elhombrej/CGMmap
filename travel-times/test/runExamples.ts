// Local test runner: checks the publish calculator the map app uses
// (src/travelTimes/publishCalculator.ts) against the examples extracted from
// the workbook by tools/extractWorkbook.py.
//
// 1. Live sheets. The three Presentacion sheets exactly as Excel last
//    calculated them, checked with the full historic summary. Every historic
//    value, estimate and published minute must match exactly.
// 2. Frozen reports. Reporte Final and the two parcial reports keep what was
//    published on 20 Oct, 30 Nov and 1 Dec 2026. These are checked with
//    src/travelTimes/publishReference.json, the trimmed file the app ships,
//    so the test also proves that trimming kept everything needed. Copies of
//    the workbook without those sheets have no reports, and this is skipped.
//
// 3. Morning shift. The workbook has no examples for the 7 morning points, so
//    these checks cover what the app adds for them: the reference has their
//    limits and a full history for 6:15 to 10:00, a calculation gives a minute
//    inside the limits, and a morning paste is read in the right order.
//
// Run it with `npm test` from the repository root or from travel-times.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  calculatePublishedValue,
  calculateTravelTimes,
  excelMinute,
  millisecondsToDayFraction,
  type HistoricSummary,
  type PublishReference,
  type PublishRoute,
  type TravelTimeRow,
  type VmsLimit,
} from "../../src/travelTimes/publishCalculator";
import { SHIFTS } from "../../src/travelTimes/shifts";

interface LiveSheetFixture {
  sheet: string;
  vms: string;
  shift: string;
  weekday: string;
  actualTimes: Array<{ vms: string; slot: string; actualTime: number | null }>;
  expectedRows: Array<Record<string, unknown> & { slot: string }>;
}

interface ReportRowFixture {
  source: string;
  vms: string;
  weekday: string;
  slot: string;
  acyclicaTime: number;
  estimatedTime: number;
  publishedMinutes: number | string;
}

interface ReferenceTablesFixture {
  vmsLimits: VmsLimit[];
  shiftSlots: Record<string, string[]>;
  errorMessage: string;
}

const travelTimesFolder: string = join(dirname(fileURLToPath(import.meta.url)), "..");
const NUMBER_TOLERANCE: number = 1e-9;

// Reports store times with twelve hours added (Excel shows 0.507 as "12:10:04"), so they are shifted back.
const REPORT_TIME_OFFSET: number = 0.5;

function readJson<JsonType>(filePath: string): JsonType {
  if (!existsSync(filePath)) throw new Error(`Missing ${filePath}. Run tools/extractWorkbook.py first (see travel-times/README.md).`);
  return JSON.parse(readFileSync(filePath, "utf8")) as JsonType;
}

// Numbers within a tiny tolerance, everything else exactly (null and undefined are the same empty cell).
function valuesMatch(expectedValue: unknown, calculatedValue: unknown): boolean {
  if (typeof expectedValue === "number" && typeof calculatedValue === "number") return Math.abs(expectedValue - calculatedValue) <= NUMBER_TOLERANCE;
  return (expectedValue ?? null) === (calculatedValue ?? null);
}

// Check 1: one Presentacion sheet, every field of every slot.
function checkLiveSheet(liveSheet: LiveSheetFixture, summary: HistoricSummary, tables: ReferenceTablesFixture): { checkedCells: number; mismatches: string[] } {
  const actualTimesBySlot: Record<string, number | null> = {};
  liveSheet.actualTimes.filter((entry) => entry.vms === liveSheet.vms).forEach((entry) => {
    actualTimesBySlot[entry.slot] = entry.actualTime;
  });
  const calculatedRows: TravelTimeRow[] = calculateTravelTimes(
    { vms: liveSheet.vms, shiftSlots: tables.shiftSlots[liveSheet.shift], weekday: liveSheet.weekday, actualTimesBySlot },
    summary,
    tables.vmsLimits.find((limit) => limit.vms === liveSheet.vms) ?? null,
    tables.errorMessage,
  );
  const mismatches: string[] = [];
  let checkedCells: number = 0;
  liveSheet.expectedRows.forEach((expectedRow, rowIndex: number) => {
    const calculatedRow: Record<string, unknown> = (calculatedRows[rowIndex] ?? {}) as unknown as Record<string, unknown>;
    Object.keys(expectedRow).forEach((fieldName: string) => {
      checkedCells += 1;
      if (!valuesMatch(expectedRow[fieldName], calculatedRow[fieldName])) {
        mismatches.push(`${expectedRow.slot} ${fieldName}: workbook ${String(expectedRow[fieldName])}, calculator ${String(calculatedRow[fieldName])}`);
      }
    });
  });
  return { checkedCells, mismatches };
}

function removeReportOffset(value: number): number {
  return value >= REPORT_TIME_OFFSET ? value - REPORT_TIME_OFFSET : value;
}

interface ReportCheck {
  label: string;
  source: string;
  reportedMinutes: number | string;
  roundingResult: number | string | null;
  isEstimable: boolean;
  calculatedMinutes: number | string | null;
  estimateDifferenceSeconds: number | null;
}

// Check 2: one frozen report (one VMS on one day). The report gives the actual
// time of each slot, so every slot after the first listed can be estimated.
function checkReportGroup(reportRows: ReportRowFixture[], reference: PublishReference): ReportCheck[] {
  const firstRow: ReportRowFixture = reportRows[0];
  const route: PublishRoute | undefined = reference.routes.find((candidate: PublishRoute) => candidate.vms === firstRow.vms);
  if (!route) throw new Error(`publishReference.json has no route for ${firstRow.vms}`);
  const actualTimesBySlot: Record<string, number> = {};
  reportRows.forEach((row: ReportRowFixture) => {
    actualTimesBySlot[row.slot] = removeReportOffset(row.acyclicaTime);
  });
  const calculatedRows: TravelTimeRow[] = calculateTravelTimes(
    { vms: route.vms, shiftSlots: reference.shiftSlots[route.shift], weekday: firstRow.weekday, actualTimesBySlot },
    reference.summary,
    route,
    reference.errorMessage,
  );
  const calculatedBySlot: Map<string, TravelTimeRow> = new Map(calculatedRows.map((row: TravelTimeRow) => [row.slot, row]));

  return reportRows.map((row: ReportRowFixture, rowIndex: number) => {
    const reportedEstimate: number = removeReportOffset(row.estimatedTime);
    const calculatedRow: TravelTimeRow | undefined = calculatedBySlot.get(row.slot);
    const isEstimable: boolean = rowIndex > 0 && typeof calculatedRow?.estimate === "number";
    return {
      label: `${row.source} ${row.vms} ${row.slot}`,
      source: row.source,
      reportedMinutes: row.publishedMinutes,
      roundingResult: calculatePublishedValue(reportedEstimate, route, reference.errorMessage),
      isEstimable,
      calculatedMinutes: isEstimable && calculatedRow ? calculatedRow.published : null,
      estimateDifferenceSeconds: isEstimable && calculatedRow ? Math.round(((calculatedRow.estimate as number) - reportedEstimate) * 86400) : null,
    };
  });
}

// Small checks for the helpers whose behaviour comes from Excel or from the app's units.
function checkHelpers(): string[] {
  const failures: string[] = [];
  const expectValue = (description: string, actualValue: unknown, expectedValue: unknown): void => {
    if (!valuesMatch(expectedValue, actualValue)) failures.push(`${description}: expected ${String(expectedValue)}, got ${String(actualValue)}`);
  };
  expectValue("MINUTE of 15 min 32 s", excelMinute((15 * 60 + 32) / 86400), 15);
  expectValue("MINUTE rounds 14 min 59.6 s up", excelMinute((14 * 60 + 59.6) / 86400), 15);
  expectValue("MINUTE wraps past an hour", excelMinute((61 * 60) / 86400), 1);
  expectValue("App milliseconds are rounded to whole seconds", millisecondsToDayFraction(595400), 595 / 86400);
  expectValue("Missing app value stays empty", millisecondsToDayFraction(null), null);
  const limit: VmsLimit = { vms: "test", maximumMinutes: 25, minimumMinutes: 10 };
  expectValue("Below the minimum gives the minimum", calculatePublishedValue(5 / 1440, limit, "No publicar"), 10);
  expectValue("Minutes equal to the maximum give the maximum", calculatePublishedValue(25.2 / 1440, limit, "No publicar"), 25);
  expectValue("Minutes above the maximum give the error", calculatePublishedValue(26.5 / 1440, limit, "No publicar"), "No publicar");
  expectValue('A limit of "N/D" gives an empty value', calculatePublishedValue(12 / 1440, { vms: "x", maximumMinutes: "N/D", minimumMinutes: "N/D" }, "No publicar"), "");
  return failures;
}

// Checks for the morning shift (Matutino), using the reference the app ships.
function checkMorningShift(reference: PublishReference): string[] {
  const failures: string[] = [];
  const expectValue = (description: string, actualValue: unknown, expectedValue: unknown): void => {
    if (JSON.stringify(actualValue) !== JSON.stringify(expectedValue)) failures.push(`${description}: expected ${JSON.stringify(expectedValue)}, got ${JSON.stringify(actualValue)}`);
  };
  const morningRoutes: PublishRoute[] = reference.routes.filter((route: PublishRoute) => route.shift === "Matutino");
  const morningSlots: string[] = reference.shiftSlots.Matutino ?? [];
  expectValue("Morning routes, in the workbook order", morningRoutes.map((route: PublishRoute) => route.routeCode), SHIFTS.Matutino.routeOrder);
  expectValue("Morning slots", [morningSlots[0], morningSlots[morningSlots.length - 1], morningSlots.length], ["6:15", "10:00", 16]);
  expectValue("Morning report starts inside the shift", morningSlots.includes(SHIFTS.Matutino.firstReportSlot), true);
  expectValue("Evening routes unchanged", reference.routes.filter((route: PublishRoute) => route.shift === "Vespertino").length, 14);

  const weekdays: string[] = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes"];
  morningRoutes.forEach((route: PublishRoute) => {
    if (typeof route.minimumMinutes !== "number" || typeof route.maximumMinutes !== "number") failures.push(`${route.routeCode}: limits are not numbers`);
    weekdays.forEach((weekday: string) => {
      const missing: string[] = morningSlots.filter((slot: string, slotIndex: number) => {
        const statistics = reference.summary[route.vms]?.[weekday]?.[slot];
        // The first slot only needs an average: its estimate is "Inicio".
        return typeof statistics?.average !== "number" || (slotIndex > 0 && typeof statistics?.variation !== "number");
      });
      if (missing.length) failures.push(`${route.routeCode} ${weekday}: no history for ${missing.join(", ")}`);
    });

    // With Acyclica equal to the historic averages, every slot from 7:00 gives a minute inside the limits.
    const actualTimesBySlot: Record<string, number | null> = {};
    morningSlots.forEach((slot: string) => {
      actualTimesBySlot[slot] = reference.summary[route.vms]?.Martes?.[slot]?.average ?? null;
    });
    const rows: TravelTimeRow[] = calculateTravelTimes({ vms: route.vms, shiftSlots: morningSlots, weekday: "Martes", actualTimesBySlot }, reference.summary, route, reference.errorMessage);
    const reportRows: TravelTimeRow[] = rows.slice(morningSlots.indexOf(SHIFTS.Matutino.firstReportSlot));
    const outside: TravelTimeRow[] = reportRows.filter(
      (row: TravelTimeRow) => typeof row.published !== "number" || row.published < (route.minimumMinutes as number) || row.published > (route.maximumMinutes as number),
    );
    if (outside.length) failures.push(`${route.routeCode}: ${outside.map((row: TravelTimeRow) => `${row.slot}=${String(row.published)}`).join(", ")}`);
  });
  expectValue("Only Total Rambla has its variation worked out from averages",
    reference.routes.filter((route: PublishRoute) => route.hasDerivedVariation).map((route: PublishRoute) => route.routeCode), ["rambla-total"]);

  // An estimate over an hour on Total Rambla (maximum 58) must not wrap around to the minimum.
  const totalRambla: PublishRoute | undefined = morningRoutes.find((route: PublishRoute) => route.routeCode === "rambla-total");
  if (totalRambla) expectValue("62-minute estimate on Total Rambla", calculatePublishedValue(62 / 1440, totalRambla, reference.errorMessage), reference.errorMessage);

  return failures;
}

function main(): void {
  const tables: ReferenceTablesFixture = readJson(join(travelTimesFolder, "fixtures", "referenceTables.json"));
  const fullSummary: HistoricSummary = readJson(join(travelTimesFolder, "fixtures", "historicSummary.json"));
  const examples: { liveSheets: LiveSheetFixture[]; reports: ReportRowFixture[] } = readJson(join(travelTimesFolder, "fixtures", "examples.json"));
  const appReference: PublishReference = readJson(join(travelTimesFolder, "..", "src", "travelTimes", "publishReference.json"));
  let hasFailure: boolean = false;

  console.log("Helper checks");
  const helperFailures: string[] = checkHelpers();
  console.log(helperFailures.length === 0 ? "  all passed" : helperFailures.map((line: string) => `  FAIL ${line}`).join("\n"));
  hasFailure ||= helperFailures.length > 0;

  console.log("\nMorning shift");
  const morningFailures: string[] = checkMorningShift(appReference);
  console.log(morningFailures.length === 0 ? "  all passed" : morningFailures.map((line: string) => `  FAIL ${line}`).join("\n"));
  hasFailure ||= morningFailures.length > 0;

  console.log("\nLive sheets (must match the workbook exactly)");
  examples.liveSheets.forEach((liveSheet: LiveSheetFixture) => {
    const hasActualTimes: boolean = liveSheet.actualTimes.some((entry) => entry.vms === liveSheet.vms && entry.actualTime !== null);
    const result = checkLiveSheet(liveSheet, fullSummary, tables);
    console.log(`  ${result.mismatches.length === 0 ? "PASS" : "FAIL"} ${liveSheet.sheet}: ${liveSheet.vms}, ${liveSheet.shift}, ${liveSheet.weekday}, ${result.checkedCells} cells${hasActualTimes ? "" : " (no Acyclica data pasted)"}`);
    result.mismatches.slice(0, 10).forEach((line: string) => console.log(`    ${line}`));
    hasFailure ||= result.mismatches.length > 0;
  });

  console.log("\nFrozen reports, using the app's publishReference.json");
  if (examples.reports.length === 0) {
    console.log("  SKIPPED: this copy of the workbook has no report sheets");
  } else {
    const groups: Map<string, ReportRowFixture[]> = new Map();
    examples.reports.forEach((row: ReportRowFixture) => {
      const key: string = `${row.source}|${row.vms}|${row.weekday}`;
      groups.set(key, [...(groups.get(key) ?? []), row]);
    });
    const results: ReportCheck[] = [];
    groups.forEach((rows: ReportRowFixture[]) => results.push(...checkReportGroup(rows, appReference)));

    const roundingMisses: ReportCheck[] = results.filter((result: ReportCheck) => result.roundingResult !== result.reportedMinutes);
    const estimable: ReportCheck[] = results.filter((result: ReportCheck) => result.isEstimable);
    const endToEndMisses: ReportCheck[] = estimable.filter((result: ReportCheck) => result.calculatedMinutes !== result.reportedMinutes);
    console.log(`  ${roundingMisses.length === 0 ? "PASS" : "FAIL"} Rounding and limits: ${results.length - roundingMisses.length}/${results.length} reported estimates give the reported minutes`);
    roundingMisses.slice(0, 10).forEach((result: ReportCheck) => console.log(`    ${result.label}: reported ${result.reportedMinutes}, rule gives ${String(result.roundingResult)}`));
    console.log(`  ${endToEndMisses.length === 0 ? "PASS" : "FAIL"} Full calculation: ${estimable.length - endToEndMisses.length}/${estimable.length} slots give the reported minutes`);
    endToEndMisses.slice(0, 10).forEach((result: ReportCheck) => console.log(`    ${result.label}: reported ${result.reportedMinutes}, calculated ${String(result.calculatedMinutes)}`));
    const largestDifference: number = Math.max(0, ...estimable.map((result: ReportCheck) => Math.abs(result.estimateDifferenceSeconds ?? 0)));
    console.log(`  Largest estimate difference vs report: ${largestDifference} s`);
    hasFailure ||= roundingMisses.length > 0 || endToEndMisses.length > 0;
  }

  console.log(hasFailure ? "\nSome checks failed." : "\nAll checks passed.");
  process.exitCode = hasFailure ? 1 : 0;
}

main();
