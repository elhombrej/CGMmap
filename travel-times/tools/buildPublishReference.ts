// Builds src/travelTimes/publishReference.json, the small file the map app
// loads to calculate the minutes to publish (see src/components/PublishList.tsx).
//
// It reads the fixtures written by extractWorkbook.py and keeps only what the
// published value needs for the 14 Acyclica routes the app loads: each route's
// VMS name, shift and limits, the shift's slots, and the historic average and
// variation for every weekday and slot of that shift. Deviation and latest
// value are left out because the published value does not use them. Operator
// names and reports are never copied, so the file is safe in the public repo.
//
// Run it after extracting a newer copy of the workbook:
//   npx tsx travel-times/tools/buildPublishReference.ts

import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HistoricSummary, PublishReference, PublishRoute, SlotStatistics, VmsLimit } from "../../src/travelTimes/publishCalculator";

interface ReferenceTablesFixture {
  vmsLimits: Array<VmsLimit & { shift: string }>;
  shiftSlots: Record<string, string[]>;
  errorMessage: string;
  routeCodes: Record<string, string>;
}

const travelTimesFolder: string = join(dirname(fileURLToPath(import.meta.url)), "..");
const outputPath: string = join(travelTimesFolder, "..", "src", "travelTimes", "publishReference.json");

// "2.1 A" (workbook header) becomes "2.1a" (Acyclica table code in the app).
function toAppRouteCode(workbookHeader: string): string {
  return workbookHeader.replace(/\s+/g, "").toLowerCase();
}

function readFixture<FixtureType>(fileName: string): FixtureType {
  return JSON.parse(readFileSync(join(travelTimesFolder, "fixtures", fileName), "utf8")) as FixtureType;
}

function main(): void {
  const referenceTables: ReferenceTablesFixture = readFixture("referenceTables.json");
  const fullSummary: HistoricSummary = readFixture("historicSummary.json");

  const routes: PublishRoute[] = Object.entries(referenceTables.routeCodes).map(([workbookHeader, vmsName]: [string, string]) => {
    const limit = referenceTables.vmsLimits.find((candidate) => candidate.vms === vmsName);
    return {
      routeCode: toAppRouteCode(workbookHeader),
      vms: vmsName,
      shift: String(limit?.shift ?? "Vespertino").trim(),
      maximumMinutes: limit?.maximumMinutes ?? "N/D",
      minimumMinutes: limit?.minimumMinutes ?? "N/D",
    };
  });

  const usedShifts: Set<string> = new Set(routes.map((route: PublishRoute) => route.shift));
  const shiftSlots: Record<string, string[]> = {};
  usedShifts.forEach((shift: string) => {
    shiftSlots[shift] = referenceTables.shiftSlots[shift] ?? [];
  });

  const summary: HistoricSummary = {};
  routes.forEach((route: PublishRoute) => {
    const slots: Set<string> = new Set(shiftSlots[route.shift]);
    Object.entries(fullSummary[route.vms] ?? {}).forEach(([weekday, statisticsBySlot]) => {
      Object.entries(statisticsBySlot).forEach(([slot, statistics]: [string, SlotStatistics]) => {
        if (!slots.has(slot)) return;
        const kept: SlotStatistics = {};
        if (typeof statistics.average === "number") kept.average = Number(statistics.average.toPrecision(12));
        if (typeof statistics.variation === "number") kept.variation = Number(statistics.variation.toPrecision(12));
        ((summary[route.vms] ??= {})[weekday] ??= {})[slot] = kept;
      });
    });
  });

  const reference: PublishReference = {
    source: "Tiempos De Viaje Formatter.xlsb (Tablas and the four Calculos pivot tables)",
    builtAt: new Date().toISOString().slice(0, 10),
    errorMessage: referenceTables.errorMessage,
    shiftSlots,
    routes,
    summary,
  };
  writeFileSync(outputPath, JSON.stringify(reference));
  const missing: string[] = routes.filter((route: PublishRoute) => !summary[route.vms]).map((route: PublishRoute) => route.routeCode);
  console.log(`Wrote ${outputPath}: ${routes.length} routes${missing.length ? `, no history for ${missing.join(", ")}` : ""}`);
}

main();
