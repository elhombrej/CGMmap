// Builds src/travelTimes/publishReference.json, the small file the map app
// loads to calculate the minutes to publish (see src/components/PublishList.tsx).
//
// It reads the fixtures written by extractWorkbook.py and keeps only what the
// published value needs for the Acyclica routes the app loads (the same codes as
// TT_ROUTES in apps-script/TravelTimes.gs): each route's VMS name, shift, family
// and limits, the shifts' slots, and the historic average and variation for
// every weekday and slot of its shift. Deviation and latest value are left out
// because the published value does not use them. Operator names and reports are
// never copied, so the file is safe in the public repo.
//
// Two shifts:
// - Vespertino: the 14 VMS signs of the workbook's paste table (its routeCodes).
// - Matutino: the 7 morning points in MORNING_ROUTES below. The workbook has no
//   paste table for them, so their workbook names are listed here by hand.
//
// When the workbook has no variation for a route (its CalculosTablaVariacion
// pivot leaves out "Total - Rambla - Entrada"), the variation of each slot is
// worked out from the historic averages of that slot and the one before. On the
// routes that have both, that differs from the workbook's variation by 0.08 % at
// the median and 0.85 % at most, so the published minute almost never changes.
// Such routes are marked with hasDerivedVariation so the list can say so.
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

// The morning points, in the order the operator lists them: app code, the VMS name the workbook's history
// and limits use (some end in a space, exactly as in the workbook), and the family shown in the list.
const MORNING_ROUTES: Array<{ routeCode: string; vms: string; family: string }> = [
  { routeCode: "1.1", vms: "1.1 H. Yrigoyen - Bv. España", family: "Ruta 1" },
  { routeCode: "1.2a", vms: "1.2a H. Yrigoyen - C.Vieja x Rambla", family: "Ruta 1" },
  { routeCode: "italia-hy", vms: "ORET Av. Italia: French > H.Yrigoyen ", family: "Av. Italia" },
  { routeCode: "italia-byo", vms: "ORET Av. Italia: French > B. y Ordoñez", family: "Av. Italia" },
  { routeCode: "italia-total", vms: "ORET: Total - Av Italia - Entrada", family: "Av. Italia" },
  { routeCode: "rambla-espana", vms: "ORET Rambla: Barradas > Bvar. España", family: "Rambla" },
  { routeCode: "rambla-total", vms: "Total - Rambla - Entrada", family: "Rambla" },
];

// "16:30" -> "16:15": the slot before, in the workbook's label format.
function previousSlotLabel(slot: string): string {
  const [hours, minutes] = slot.split(":").map(Number);
  const total: number = (hours * 60 + minutes - 15 + 1440) % 1440;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function readFixture<FixtureType>(fileName: string): FixtureType {
  return JSON.parse(readFileSync(join(travelTimesFolder, "fixtures", fileName), "utf8")) as FixtureType;
}

function main(): void {
  const referenceTables: ReferenceTablesFixture = readFixture("referenceTables.json");
  const fullSummary: HistoricSummary = readFixture("historicSummary.json");

  // Each route's shift and limits come from the workbook's VMS table, found by its exact name.
  const buildRoute = (routeCode: string, vmsName: string, family: string, fallbackShift: string): PublishRoute => {
    const limit = referenceTables.vmsLimits.find((candidate) => candidate.vms === vmsName);
    return {
      routeCode,
      vms: vmsName,
      shift: String(limit?.shift ?? fallbackShift).trim(),
      family,
      maximumMinutes: limit?.maximumMinutes ?? "N/D",
      minimumMinutes: limit?.minimumMinutes ?? "N/D",
    };
  };
  const eveningRoutes: PublishRoute[] = Object.entries(referenceTables.routeCodes).map(([workbookHeader, vmsName]: [string, string]) => {
    const routeCode: string = toAppRouteCode(workbookHeader);
    return buildRoute(routeCode, vmsName, `Ruta ${routeCode.split(".")[0]}`, "Vespertino");
  });
  const morningRoutes: PublishRoute[] = MORNING_ROUTES.map((morningRoute) => buildRoute(morningRoute.routeCode, morningRoute.vms, morningRoute.family, "Matutino"));
  const routes: PublishRoute[] = [...morningRoutes, ...eveningRoutes];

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
        let variation: number | undefined = typeof statistics.variation === "number" ? statistics.variation : undefined;
        // No variation in the workbook: the change between this slot's average and the previous slot's.
        const previousAverage: number | undefined = statisticsBySlot[previousSlotLabel(slot)]?.average;
        if (variation === undefined && typeof statistics.average === "number" && typeof previousAverage === "number" && previousAverage > 0) {
          variation = statistics.average / previousAverage - 1;
          route.hasDerivedVariation = true;
        }
        if (variation !== undefined) kept.variation = Number(variation.toPrecision(12));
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
  const derived: string[] = routes.filter((route: PublishRoute) => route.hasDerivedVariation).map((route: PublishRoute) => route.routeCode);
  console.log(
    `Wrote ${outputPath}: ${routes.length} routes` +
      (missing.length ? `, no history for ${missing.join(", ")}` : "") +
      (derived.length ? `, variation from averages for ${derived.join(", ")}` : ""),
  );
}

main();
