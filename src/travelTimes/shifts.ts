// The two travel-time shifts, morning and evening, as both tabs of the travel-times drawer use them.
// Each shift has its own Acyclica routes (apps-script/TravelTimes.gs tags every column with its shift)
// and its own slots, taken from the workbook's "Turnosporhora" table:
// - Matutino: 6:15 to 10:00. The report and the list cover 7:00 to 10:00; the three slots before 7:00 give
//   the 7:00 estimate its previous Acyclica time, the same way 15:45 to 16:15 do for the evening's 16:30.
// - Vespertino: 15:45 to 20:30, reported from 16:30.
//
// Used by TravelTimesDrawer.tsx (default range and columns of "Tabla Acyclica"), PublishList.tsx (which
// routes to calculate and which rows to report) and acyclicaPaste.ts (default column order of a paste).

import type { TravelTimeColumn } from "../../shared/types";
import { currentMontevideoSlot, SLOT_MINUTES } from "./timeWindow";

export type ShiftName = "Matutino" | "Vespertino";

export interface ShiftDefinition {
  name: ShiftName;
  // Short Spanish label for the shift switch.
  label: string;
  // First and last 15-minute slot of the shift, as slot numbers of the day (minutes since midnight / 15).
  firstSlot: number;
  lastSlot: number;
  // First slot of "Copiar reporte" and of the list, as the workbook writes slots ("7:00", "16:30").
  firstReportSlot: string;
  // Column order of an Acyclica paste without a title row: the order the operator copies the routes in.
  pasteRouteOrder: string[];
}

function slotNumber(hours: number, minutes: number): number {
  return (hours * 60 + minutes) / SLOT_MINUTES;
}

export const SHIFTS: Record<ShiftName, ShiftDefinition> = {
  Matutino: {
    name: "Matutino",
    label: "Mañana",
    firstSlot: slotNumber(6, 15),
    lastSlot: slotNumber(10, 0),
    firstReportSlot: "7:00",
    pasteRouteOrder: ["1.1", "1.2a", "italia-hy", "italia-byo", "italia-total", "rambla-espana", "rambla-total"],
  },
  Vespertino: {
    name: "Vespertino",
    label: "Tarde",
    firstSlot: slotNumber(15, 45),
    lastSlot: slotNumber(20, 30),
    firstReportSlot: "16:30",
    // The order of the workbook's "Presentacion" paste table (Tabla4).
    pasteRouteOrder: ["2.1a", "2.1b", "2.2a", "2.2b", "4.1a", "4.1b", "4.2a", "4.2b", "5.1", "5.2a", "5.2b", "6.1", "6.2", "6.3"],
  },
};

export const SHIFT_NAMES: ShiftName[] = ["Matutino", "Vespertino"];

// The shift an operator is most likely working on now: the morning one until noon, the evening one after.
export function currentShiftName(now: number = Date.now()): ShiftName {
  return currentMontevideoSlot(now) < slotNumber(12, 0) ? "Matutino" : "Vespertino";
}

// The shift of a column of the Acyclica table. Tables cached before the morning routes existed have no
// shift on their columns, and all of those were evening routes.
export function columnShiftName(column: TravelTimeColumn): ShiftName {
  return column.shift === "Matutino" ? "Matutino" : "Vespertino";
}

// Short labels for the morning points, whose route codes are identifiers rather than sign numbers.
// The evening codes ("2.1a") and the morning signs "1.1" and "1.2a" are shown as they are.
const ROUTE_LABELS: Record<string, string> = {
  "italia-hy": "FR > HY",
  "italia-byo": "FR > ByO",
  "italia-total": "Total AI",
  "rambla-espana": "BA > BE",
  "rambla-total": "Total RB",
};

// The label shown in bold for a route code, in the list, the grids and the paste comparison.
export function routeLabel(routeCode: string): string {
  return ROUTE_LABELS[routeCode.toLowerCase()] ?? routeCode;
}
