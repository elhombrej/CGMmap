// Time helpers for the travel-times drawer (src/components/TravelTimesDrawer.tsx).
// The table has 96 rows, one per 15-minute slot of a Montevideo day. By default it shows the
// evening shift, 15:45 to 20:30, but for today it only goes up to the slot that has already
// started: at 16:10 the last row is 16:00, and at 16:16 it becomes 16:15.

export const SLOT_MINUTES: number = 15;
export const SLOTS_PER_DAY: number = 96;

// Evening shift defaults, as slot numbers (slot = minutes since midnight / 15).
export const EVENING_START_SLOT: number = (15 * 60 + 45) / SLOT_MINUTES; // 15:45 -> 63
export const EVENING_END_SLOT: number = (20 * 60 + 30) / SLOT_MINUTES; // 20:30 -> 82

// Uruguay is UTC-3 all year (no daylight saving), so a fixed offset is exact.
const MONTEVIDEO_OFFSET_MILLISECONDS: number = -3 * 3600000;

// "00:00" ... "23:45".
export const SLOT_LABELS: string[] = Array.from({ length: SLOTS_PER_DAY }, (_unused: unknown, slotIndex: number) => {
  const hours: string = String(Math.floor(slotIndex / 4)).padStart(2, "0");
  const minutes: string = String((slotIndex % 4) * SLOT_MINUTES).padStart(2, "0");
  return `${hours}:${minutes}`;
});

// Today's date in Montevideo as YYYY-MM-DD.
export function montevideoToday(now: number = Date.now()): string {
  return new Date(now + MONTEVIDEO_OFFSET_MILLISECONDS).toISOString().slice(0, 10);
}

// The slot that contains the current Montevideo time (16:10 -> slot of 16:00).
export function currentMontevideoSlot(now: number = Date.now()): number {
  const shifted: Date = new Date(now + MONTEVIDEO_OFFSET_MILLISECONDS);
  return Math.floor((shifted.getUTCHours() * 60 + shifted.getUTCMinutes()) / SLOT_MINUTES);
}

// Milliseconds until the next quarter hour begins, used to schedule the automatic reload.
export function millisecondsUntilNextSlot(now: number = Date.now()): number {
  const slotLength: number = SLOT_MINUTES * 60000;
  return slotLength - (now % slotLength);
}

export function shiftDay(day: string, deltaDays: number): string {
  const date: Date = new Date(day + "T00:00:00Z");
  date.setUTCDate(date.getUTCDate() + deltaDays);
  return date.toISOString().slice(0, 10);
}

export interface SlotRange {
  fromSlot: number;
  toSlot: number;
}

// The automatic range when the user has not picked one.
// Past days: the whole evening shift. Today after 15:45: from 15:45 up to the current slot (never past 20:30).
// Today before 15:45 the shift has not started, so it shows the day so far instead of an empty table.
export function defaultSlotRange(day: string, now: number = Date.now()): SlotRange {
  if (day !== montevideoToday(now)) return { fromSlot: EVENING_START_SLOT, toSlot: EVENING_END_SLOT };
  const currentSlot: number = currentMontevideoSlot(now);
  if (currentSlot < EVENING_START_SLOT) return { fromSlot: 0, toSlot: currentSlot };
  return { fromSlot: EVENING_START_SLOT, toSlot: Math.min(EVENING_END_SLOT, currentSlot) };
}

// "25:41" style mm:ss from milliseconds, or an em dash when there is no value.
export function formatTravelTime(milliseconds: number | null | undefined): string {
  if (milliseconds === null || milliseconds === undefined) return "—";
  const totalSeconds: number = Math.round(milliseconds / 1000);
  return `${Math.floor(totalSeconds / 60)}:${String(totalSeconds % 60).padStart(2, "0")}`;
}
