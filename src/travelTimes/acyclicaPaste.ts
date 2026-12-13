// Reads the Acyclica table an operator copies, the same block they paste into
// the workbook's "Presentacion" sheet (table Tabla4: a "Time" column and one
// column per route, "2.1 A" to "6.3"), so the app can compare it with the
// Acyclica values it loads itself and, when asked, calculate from it.
//
// Used by src/components/PublishList.tsx (the paste box in the "Para publicar"
// tab) and checked by travel-times/test/runExamples.ts.
//
// Rules, matching the workbook:
// - Travel times come as "mm:ss" ("9:55" is 9 minutes 55 seconds). Excel reads
//   that as hours and minutes and the workbook converts it back; here it is
//   read as minutes and seconds directly. "0:09:55" also works.
// - Columns follow the shift's order unless a header row names them. Evening:
//   the workbook's order (2.1 A, 2.1 B, 2.2 A, 2.2 B, 4.1 A, 4.1 B, 4.2 A, 4.2 B,
//   5.1, 5.2 A, 5.2 B, 6.1, 6.2, 6.3). Morning: 1.1, 1.2 A, French > H. Yrigoyen,
//   French > B. y Ordoñez, Total Av. Italia, Barradas > Bvar. España, Total
//   Rambla (SHIFTS in src/travelTimes/shifts.ts gives both orders). A header may
//   use the workbook codes ("2.1 A") or the Acyclica names ("ORET Rambla: ...").
// - Rows go to the shift's slots in order (first row 15:45 or 6:15, then the
//   next quarter hour, ...), like the workbook does: it ignores the "Time"
//   column. The time of the first row is kept so the app can warn when it is
//   not the start of the shift.

// The evening order; parsePastedAcyclica uses it when no other order is given.
export const WORKBOOK_ROUTE_ORDER: string[] = ["2.1a", "2.1b", "2.2a", "2.2b", "4.1a", "4.1b", "4.2a", "4.2b", "5.1", "5.2a", "5.2b", "6.1", "6.2", "6.3"];

export interface PastedAcyclica {
  // routeCode -> slot label ("16:30") -> travel time in seconds, or null when the cell was empty.
  secondsByRoute: Record<string, Record<string, number | null>>;
  routeCodes: string[];
  slots: string[];
  hasTimeColumn: boolean;
  hasHeaderRow: boolean;
  // The slot of the first row's "Time" cell, when the paste has one ("15:45").
  firstRowTimeSlot: string | null;
}

const ROUTE_CODE_PATTERN: RegExp = /^\s*(?:vms\s*)?(\d)\s*\.\s*(\d)\s*([ab])?\b/i;

// Morning routes recognised by the words of their Acyclica or workbook names, checked before the code
// pattern because "VMS 1.2 H. Yrigoyen - C. Vieja x Rambla" has no "a" and the ORET routes have no code.
const MORNING_NAME_RULES: Array<{ routeCode: string; words: string[] }> = [
  { routeCode: "italia-hy", words: ["french", "yrigoyen"] },
  { routeCode: "italia-byo", words: ["french", "ordo"] },
  { routeCode: "italia-total", words: ["total", "italia", "entrada"] },
  { routeCode: "rambla-espana", words: ["barradas", "espana"] },
  { routeCode: "rambla-total", words: ["total", "rambla", "entrada"] },
  { routeCode: "1.2a", words: ["vieja", "rambla"] },
  { routeCode: "1.2b", words: ["vieja", "sarmiento"] },
];

// Lower case without accents, so "España" and "Espana" match.
function plainText(text: string): string {
  return text.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

// "2.1 A", "VMS 2.1a ..." -> "2.1a"; "ORET Rambla: Barradas > Bvar. España" -> "rambla-espana"; anything else -> null.
export function routeCodeFromHeader(header: string): string | null {
  const plainHeader: string = plainText(header);
  const nameRule = MORNING_NAME_RULES.find((rule) => rule.words.every((word: string) => plainHeader.includes(word)));
  if (nameRule) return nameRule.routeCode;
  const match: RegExpMatchArray | null = header.match(ROUTE_CODE_PATTERN);
  if (!match) return null;
  return `${match[1]}.${match[2]}${(match[3] ?? "").toLowerCase()}`;
}

// "9:55" -> 595, "0:09:55" -> 595, "1:05:10" -> 3910, "" or "0:00" -> null.
export function parseTravelTimeSeconds(cell: string): number | null {
  const text: string = cell.trim();
  if (!/^\d{1,3}:\d{2}(:\d{2})?$/.test(text)) return null;
  const parts: number[] = text.split(":").map(Number);
  const seconds: number = parts.length === 3 ? parts[0] * 3600 + parts[1] * 60 + parts[2] : parts[0] * 60 + parts[1];
  return seconds > 0 ? seconds : null;
}

// Reads the clock time of a "Time" cell ("15:45", "3:45 PM", "03/12/2026 15:45:00") as a slot label
// without a leading zero ("15:45", "9:00"), the format of the workbook's slots. Returns null when it is not a time.
export function slotLabelFromTimeCell(cell: string): string | null {
  const match: RegExpMatchArray | null = cell.trim().match(/(\d{1,2}):(\d{2})(?::\d{2})?\s*(a\.?\s*m\.?|p\.?\s*m\.?)?$/i);
  if (!match) return null;
  let hours: number = Number(match[1]);
  const minutes: number = Number(match[2]);
  const meridiem: string = (match[3] ?? "").replace(/[\s.]/g, "").toLowerCase();
  if (meridiem === "pm" && hours < 12) hours += 12;
  if (meridiem === "am" && hours === 12) hours = 0;
  if (hours > 23 || minutes > 59) return null;
  const slotMinutes: number = Math.floor((hours * 60 + minutes) / 15) * 15;
  return `${Math.floor(slotMinutes / 60)}:${String(slotMinutes % 60).padStart(2, "0")}`;
}

function splitCells(line: string): string[] {
  return line.includes("\t") ? line.split("\t") : line.trim().split(/\s{2,}|;/);
}

// Parses the pasted text. Rows are given the shift's slots in order; rows past the end of the shift are dropped.
// routeOrder is the column order of a paste without a header row (the shift's pasteRouteOrder).
export function parsePastedAcyclica(text: string, shiftSlots: string[], routeOrder: string[] = WORKBOOK_ROUTE_ORDER): PastedAcyclica | null {
  const lines: string[][] = text.split(/\r?\n/).map(splitCells).filter((cells: string[]) => cells.some((cell: string) => cell.trim() !== ""));
  if (!lines.length) return null;

  // A header row names at least one route and holds no travel times; its codes replace the default order.
  const headerCodes: Array<string | null> = lines[0].map(routeCodeFromHeader);
  const hasHeaderRow: boolean = headerCodes.some(Boolean) && lines[0].every((cell: string) => parseTravelTimeSeconds(cell) === null);
  const dataLines: string[][] = hasHeaderRow ? lines.slice(1) : lines;
  if (!dataLines.length) return null;

  // The first column is the time when the header says so ("Time"), or when rows have one cell more than routes.
  const widestRow: number = Math.max(...dataLines.map((cells: string[]) => cells.length));
  const hasTimeColumn: boolean = hasHeaderRow
    ? headerCodes[0] === null
    : widestRow > routeOrder.length || (dataLines[0].length > 1 && /[/\-]|am|pm|\d:\d{2}:\d{2}/i.test(dataLines[0][0]));
  const firstValueColumn: number = hasTimeColumn ? 1 : 0;

  const routeCodes: string[] = [];
  const columnRoutes: Array<string | null> = [];
  for (let columnIndex: number = firstValueColumn; columnIndex < widestRow; columnIndex += 1) {
    const routeCode: string | null = hasHeaderRow ? headerCodes[columnIndex] ?? null : routeOrder[columnIndex - firstValueColumn] ?? null;
    columnRoutes[columnIndex] = routeCode;
    if (routeCode && !routeCodes.includes(routeCode)) routeCodes.push(routeCode);
  }

  const secondsByRoute: Record<string, Record<string, number | null>> = {};
  routeCodes.forEach((routeCode: string) => {
    secondsByRoute[routeCode] = {};
  });
  const slots: string[] = [];
  dataLines.forEach((cells: string[], rowIndex: number) => {
    const slot: string | null = shiftSlots[rowIndex] ?? null;
    if (!slot) return;
    if (!slots.includes(slot)) slots.push(slot);
    for (let columnIndex: number = firstValueColumn; columnIndex < cells.length; columnIndex += 1) {
      const routeCode: string | null = columnRoutes[columnIndex] ?? null;
      if (routeCode) secondsByRoute[routeCode][slot] = parseTravelTimeSeconds(cells[columnIndex]);
    }
  });
  if (!slots.length || !routeCodes.length) return null;
  const firstRowTimeSlot: string | null = hasTimeColumn ? slotLabelFromTimeCell(dataLines[0][0] ?? "") : null;
  return { secondsByRoute, routeCodes, slots, hasTimeColumn, hasHeaderRow, firstRowTimeSlot };
}

export interface RouteComparison {
  routeCode: string;
  comparedSlots: number;
  // Average absolute difference between the pasted value and the app's value for the same slot, in seconds.
  averageDifferenceSeconds: number | null;
  // Another app route whose values fit the pasted column clearly better, when there is one.
  betterMatchRouteCode: string | null;
  betterMatchDifferenceSeconds: number | null;
  // Whether the pasted column fits the app's values one slot earlier clearly better.
  isOneSlotLate: boolean;
}

// Compares each pasted column with the app's own values. appSecondsByRoute uses the same
// routeCode -> slot -> seconds layout. A pasted column is checked against every app route and
// against its own route shifted by one slot, to reveal swapped columns or a one-row offset.
export function comparePastedWithApp(
  pasted: PastedAcyclica,
  appSecondsByRoute: Record<string, Record<string, number | null>>,
  allSlots: string[],
): RouteComparison[] {
  const averageDifference = (pastedValues: Record<string, number | null>, appValues: Record<string, number | null> | undefined, slotShift: number): { average: number | null; count: number } => {
    if (!appValues) return { average: null, count: 0 };
    let total: number = 0;
    let count: number = 0;
    Object.entries(pastedValues).forEach(([slot, pastedSeconds]) => {
      const slotIndex: number = allSlots.indexOf(slot);
      const appSlot: string | undefined = allSlots[slotIndex + slotShift];
      const appSeconds: number | null | undefined = appSlot === undefined ? undefined : appValues[appSlot];
      if (pastedSeconds === null || appSeconds === null || appSeconds === undefined || slotIndex < 0) return;
      total += Math.abs(pastedSeconds - appSeconds);
      count += 1;
    });
    return { average: count ? Math.round(total / count) : null, count };
  };

  return pasted.routeCodes.map((routeCode: string): RouteComparison => {
    const pastedValues: Record<string, number | null> = pasted.secondsByRoute[routeCode];
    const own = averageDifference(pastedValues, appSecondsByRoute[routeCode], 0);
    const shifted = averageDifference(pastedValues, appSecondsByRoute[routeCode], -1);
    let betterMatchRouteCode: string | null = null;
    let betterMatchDifferenceSeconds: number | null = null;
    Object.keys(appSecondsByRoute).forEach((otherRouteCode: string) => {
      if (otherRouteCode === routeCode) return;
      const other = averageDifference(pastedValues, appSecondsByRoute[otherRouteCode], 0);
      if (other.average === null) return;
      const beatsOwn: boolean = own.average === null || other.average + 30 < own.average;
      if (beatsOwn && (betterMatchDifferenceSeconds === null || other.average < betterMatchDifferenceSeconds)) {
        betterMatchRouteCode = otherRouteCode;
        betterMatchDifferenceSeconds = other.average;
      }
    });
    return {
      routeCode,
      comparedSlots: own.count,
      averageDifferenceSeconds: own.average,
      betterMatchRouteCode,
      betterMatchDifferenceSeconds,
      isOneSlotLate: own.average !== null && shifted.average !== null && shifted.count >= 2 && shifted.average + 20 < own.average,
    };
  });
}
