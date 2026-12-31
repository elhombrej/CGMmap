// Works out the minutes to publish of every sign of a shift from one day of Acyclica times. "Para publicar"
// (src/components/PublishList.tsx) shows them, and the automatic mode of the admin site (src/admin/autoSend/) prepares the
// signs' messages with them, so both always have the same numbers.

import type { TravelTimeColumn, TravelTimeTable } from "../../shared/types";
import {
  calculateTravelTimes,
  millisecondsToDayFraction,
  START_MARKER,
  type PublishedValue,
  type PublishReference,
  type PublishRoute,
  type TravelTimeRow,
} from "./publishCalculator";
import type { ShiftName } from "./shifts";
import { currentMontevideoSlot, montevideoToday, SLOT_MINUTES } from "./timeWindow";

// One route after the calculation: its rows for every slot of its shift.
export interface RouteResult {
  route: PublishRoute;
  rows: TravelTimeRow[];
  error?: string;
}

export interface PublishResult {
  day: string;
  shift: ShiftName;
  weekday: string;
  generatedAt: number;
  shiftSlots: string[];
  // The slot the list at the top shows: the next quarter hour today, the last slot of the shift on past days.
  focusSlotIndex: number;
  routeResults: RouteResult[];
}

// Spanish weekday names exactly as the workbook's pivots use them (index 0 is Sunday).
const WEEKDAY_NAMES: string[] = ["Domingo", "Lunes", "Martes", "Miércoles", "Jueves", "Viernes", "Sábado"];

// "16:30" -> slot number of the day (66), matching the index of the Acyclica table's values.
export function slotNumberFromLabel(label: string): number {
  const [hours, minutes] = label.split(":").map(Number);
  return (hours * 60 + minutes) / SLOT_MINUTES;
}

function weekdayOfDay(day: string): string {
  return WEEKDAY_NAMES[new Date(day + "T12:00:00Z").getUTCDay()];
}

export function isBlockedValue(value: PublishedValue): boolean {
  return typeof value === "string" && value !== "" && value !== START_MARKER;
}

// Picks the slot the operator is about to publish: today it is the quarter hour after the current one
// (its estimate uses the Acyclica time of the current one), clamped to the shift; past days show the last slot.
function chooseFocusSlotIndex(day: string, shiftSlots: string[]): number {
  if (day !== montevideoToday()) return shiftSlots.length - 1;
  const nextSlotNumber: number = currentMontevideoSlot() + 1;
  const index: number = shiftSlots.findIndex((slot: string) => slotNumberFromLabel(slot) === nextSlotNumber);
  if (index >= 0) return index;
  return nextSlotNumber < slotNumberFromLabel(shiftSlots[0]) ? 0 : shiftSlots.length - 1;
}

// Runs the calculator for every route of one shift of the reference with one day of Acyclica values.
// Slots of today that have not started yet are left empty, so they never use partial future data.
export function calculateAllRoutes(reference: PublishReference, table: TravelTimeTable, day: string, shift: ShiftName): PublishResult {
  const weekday: string = weekdayOfDay(day);
  const lastStartedSlot: number = day === montevideoToday() ? currentMontevideoSlot() : Number.POSITIVE_INFINITY;
  const shiftRoutes: PublishRoute[] = reference.routes.filter((route: PublishRoute) => route.shift === shift);
  const routeResults: RouteResult[] = shiftRoutes.map((route: PublishRoute) => {
    const shiftSlots: string[] = reference.shiftSlots[route.shift] ?? [];
    const column: TravelTimeColumn | undefined = table.columns.find((candidate: TravelTimeColumn) => candidate.code.toLowerCase() === route.routeCode);
    const actualTimesBySlot: Record<string, number | null> = {};
    shiftSlots.forEach((slot: string) => {
      const slotNumber: number = slotNumberFromLabel(slot);
      actualTimesBySlot[slot] = slotNumber <= lastStartedSlot ? millisecondsToDayFraction(column?.values[slotNumber]) : null;
    });
    const rows: TravelTimeRow[] = calculateTravelTimes({ vms: route.vms, shiftSlots, weekday, actualTimesBySlot }, reference.summary, route, reference.errorMessage);
    return { route, rows, error: column ? column.error : "sin datos de Acyclica" };
  });
  const shiftSlots: string[] = reference.shiftSlots[shift] ?? [];
  return { day, shift, weekday, generatedAt: table.generatedAt, shiftSlots, focusSlotIndex: chooseFocusSlotIndex(day, shiftSlots), routeResults };
}
