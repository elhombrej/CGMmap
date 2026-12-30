// Reads the history from a copy of the travel times workbook ("Tiempos de viaje", .xlsb), so an operator can update it
// from "Configuración" without anyone publishing a new version of the map. It runs in the worker historyWorker.ts.
//
// From "Historico Nº2" (one row per VMS, day and quarter hour) it works out the averages and variations itself, with
// the same rule as the workbook's pivot tables: only the rows marked "Valido". The pivots are not read, because Excel
// leaves them as they were until someone refreshes them. From "Tablas" it takes each sign's limits.
// travel-times/test/readWorkbook.ts checks that this gives the same as travel-times/tools/buildPublishReference.ts.

import type { PublishReference, PublishRoute } from "./publishCalculator";
import { packAverage, packVariation, type TravelTimeHistory, type WeekdayHistory } from "./publishHistory";
import { openXlsbWorkbook, type CellValue, type SheetRow, type XlsbWorkbook } from "./xlsbReader";

export interface WorkbookHistory {
  history: TravelTimeHistory;
  // Weekday and slot pairs, of every route, that have no travel times.
  missingSlotCount: number;
}

// A problem with the file, in words for the operator.
export class WorkbookProblem extends Error {}

const LIMITS_SHEET_NAME: string = "Tablas";
const HISTORY_SHEET_PATTERN: RegExp = /^hist[oó]rico/i;
const WORKDAY_NAMES: string[] = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes"];
const EXCEL_DAY_ZERO_MILLISECONDS: number = Date.UTC(1899, 11, 30);
const SLOT_MINUTES: number = 15;

// Sum and count of the values of one weekday and slot.
interface RunningAverage {
  sum: number;
  count: number;
}

interface SlotTotals {
  average: RunningAverage;
  variation: RunningAverage;
}

function addValue(running: RunningAverage, value: number): void {
  running.sum += value;
  running.count += 1;
}

function averageOf(running: RunningAverage | undefined): number | null {
  return running && running.count > 0 ? running.sum / running.count : null;
}

// 46360 -> "2026-12-04".
function excelDateToDay(serialNumber: number): string {
  return new Date(EXCEL_DAY_ZERO_MILLISECONDS + Math.floor(serialNumber) * 86400000).toISOString().slice(0, 10);
}

// "16:30" -> "16:15".
function previousSlotLabel(slot: string): string {
  const [hours, minutes] = slot.split(":").map(Number);
  const total: number = (hours * 60 + minutes - SLOT_MINUTES + 1440) % 1440;
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

// The column of each title in a header row. The first one wins: "Tablas" has some titles twice.
function findColumns<Title extends string>(sheetName: string, headerRow: SheetRow, titles: Title[]): Record<Title, number> {
  const columnByTitle: Map<CellValue, number> = new Map();
  [...headerRow].sort(([first], [second]) => first - second).forEach(([column, title]: [number, CellValue]) => {
    if (!columnByTitle.has(title)) columnByTitle.set(title, column);
  });
  return Object.fromEntries(titles.map((title: Title) => {
    const column: number | undefined = columnByTitle.get(title);
    if (column === undefined) throw new WorkbookProblem(`A la hoja “${sheetName}” le falta la columna “${title}”.`);
    return [title, column];
  })) as Record<Title, number>;
}

async function readLimits(workbook: XlsbWorkbook, routes: PublishRoute[]): Promise<TravelTimeHistory["limits"]> {
  const limitsByVms: Map<CellValue, [CellValue | undefined, CellValue | undefined]> = new Map();
  let columns: Record<"VMS" | "T Max" | "T Min", number> | null = null;
  await workbook.readSheet(LIMITS_SHEET_NAME, null, (row: SheetRow) => {
    if (!columns) return void (columns = findColumns(LIMITS_SHEET_NAME, row, ["VMS", "T Max", "T Min"]));
    const vms: CellValue | undefined = row.get(columns.VMS);
    if (vms !== undefined && !limitsByVms.has(vms)) limitsByVms.set(vms, [row.get(columns["T Min"]), row.get(columns["T Max"])]);
  });
  return Object.fromEntries(routes.map((route: PublishRoute) => {
    const [minimum, maximum] = limitsByVms.get(route.vms) ?? [];
    if (typeof minimum !== "number" || typeof maximum !== "number" || minimum > maximum) {
      throw new WorkbookProblem(`La hoja “${LIMITS_SHEET_NAME}” no tiene el mínimo y el máximo de “${route.vms.trim()}”.`);
    }
    return [route.routeCode, [minimum, maximum]];
  }));
}

export async function readHistoryWorkbook(file: Blob, reference: PublishReference, onProgress: (part: number) => void): Promise<WorkbookHistory> {
  let workbook: XlsbWorkbook;
  try {
    workbook = await openXlsbWorkbook(file);
  } catch (error) {
    console.warn("[Mapa CGM] planilla:", error);
    throw new WorkbookProblem("No es una planilla .xlsb de Excel, o el archivo está dañado.");
  }
  const historySheetName: string | undefined = workbook.sheetNames.find((sheetName: string) => HISTORY_SHEET_PATTERN.test(sheetName));
  if (!historySheetName || !workbook.sheetNames.includes(LIMITS_SHEET_NAME)) {
    throw new WorkbookProblem("No es la planilla de tiempos de viaje: faltan las hojas “Historico Nº2” o “Tablas”.");
  }
  const limits: TravelTimeHistory["limits"] = await readLimits(workbook, reference.routes);

  // The titles are in the first row, so it is read alone first: only the needed columns are decoded afterwards.
  let headerRow: SheetRow = new Map();
  await workbook.readSheet(historySheetName, null, (row: SheetRow) => {
    headerRow = row;
    return false;
  });
  const columns = findColumns(historySheetName, headerRow, ["VMS", "Fecha", "Hora", "Diasemana", "Strength Transformado", "Valido", "Variacion"]);

  // vms -> "Lunes 16:30" -> its totals. Only the VMS the map uses are kept.
  const totalsByVms: Map<CellValue, Map<string, SlotTotals>> = new Map(reference.routes.map((route: PublishRoute) => [route.vms, new Map()]));
  let firstDate: number = Infinity;
  let lastDate: number = -Infinity;
  await workbook.readSheet(historySheetName, new Set(Object.values(columns)), (row: SheetRow, rowIndex: number) => {
    if (rowIndex === 0 || row.get(columns.Valido) !== "Valido") return;
    const totalsBySlot: Map<string, SlotTotals> | undefined = totalsByVms.get(row.get(columns.VMS) ?? "");
    const travelTime: CellValue | undefined = row.get(columns["Strength Transformado"]);
    const date: CellValue | undefined = row.get(columns.Fecha);
    if (!totalsBySlot || typeof travelTime !== "number" || typeof date !== "number") return;
    firstDate = Math.min(firstDate, date);
    lastDate = Math.max(lastDate, date);
    const key: string = `${row.get(columns.Diasemana)} ${row.get(columns.Hora)}`;
    let totals: SlotTotals | undefined = totalsBySlot.get(key);
    if (!totals) totalsBySlot.set(key, (totals = { average: { sum: 0, count: 0 }, variation: { sum: 0, count: 0 } }));
    addValue(totals.average, travelTime);
    const variation: CellValue | undefined = row.get(columns.Variacion);
    if (typeof variation === "number") addValue(totals.variation, variation);
  }, onProgress);

  let missingSlotCount: number = 0;
  const statistics: TravelTimeHistory["statistics"] = {};
  reference.routes.forEach((route: PublishRoute) => {
    const totalsBySlot: Map<string, SlotTotals> = totalsByVms.get(route.vms)!;
    if (!totalsBySlot.size) throw new WorkbookProblem(`El histórico no tiene datos de “${route.vms.trim()}”.`);
    statistics[route.routeCode] = Object.fromEntries(WORKDAY_NAMES.map((weekday: string): [string, WeekdayHistory] => {
      const averages: Array<number | null> = [];
      const variations: Array<number | null> = [];
      reference.shiftSlots[route.shift].forEach((slot: string) => {
        const totals: SlotTotals | undefined = totalsBySlot.get(`${weekday} ${slot}`);
        const average: number | null = averageOf(totals?.average);
        let variation: number | null = averageOf(totals?.variation);
        // The workbook publishes no variation for this route: the change between the two averages is used, like in
        // travel-times/tools/buildPublishReference.ts.
        if (route.hasDerivedVariation) {
          const previousAverage: number | null = averageOf(totalsBySlot.get(`${weekday} ${previousSlotLabel(slot)}`)?.average);
          variation = average !== null && previousAverage ? average / previousAverage - 1 : null;
        }
        if (average === null || variation === null) missingSlotCount += 1;
        averages.push(average === null ? null : packAverage(average));
        variations.push(variation === null ? null : packVariation(variation));
      });
      return [weekday, [averages, variations]];
    }));
  });
  return { history: { from: excelDateToDay(firstDate), through: excelDateToDay(lastDate), limits, statistics }, missingSlotCount };
}
