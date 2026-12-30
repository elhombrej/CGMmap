// The history an operator loads from the workbook in "Configuración" (src/components/TravelTimesSettings.tsx), shared
// by everyone, and how it takes the place of the one published with the map (publishReference.json).
//
// Only what the published minutes need is kept, and in short form: it is stored in the Apps Script's properties
// (apps-script/TravelTimesHistory.gs), which are small. The routes, their names and the shifts always come from
// publishReference.json; the loaded history replaces the averages, the variations and each sign's limits.

import { SECONDS_PER_DAY, type HistoricSummary, type PublishReference, type PublishRoute, type SlotStatistics } from "./publishCalculator";

// One weekday of one route: the average of each slot of its shift in milliseconds, and the variation from the slot
// before in ten-millionths. null is a slot without history.
export type WeekdayHistory = [averages: Array<number | null>, variations: Array<number | null>];

export interface TravelTimeHistory {
  // First and last day of the travel times, as "2026-12-04".
  from: string;
  through: string;
  // Minimum and maximum minutes of each sign, by route code.
  limits: Record<string, [minimum: number, maximum: number]>;
  // By route code and then weekday ("Lunes").
  statistics: Record<string, Record<string, WeekdayHistory>>;
}

// The history as the server answers it, with who loaded it.
export interface SavedTravelTimeHistory extends TravelTimeHistory {
  savedBy: string;
  savedAt: number;
}

const MILLISECONDS_PER_DAY: number = SECONDS_PER_DAY * 1000;
const VARIATION_SCALE: number = 1e7;

export function packAverage(dayFraction: number): number {
  return Math.round(dayFraction * MILLISECONDS_PER_DAY);
}

export function packVariation(variation: number): number {
  return Math.round(variation * VARIATION_SCALE);
}

// The reference the calculator uses, with the loaded history in place of the published one. It throws when the history
// does not cover the routes and slots of this version of the map, so a wrong value is never published in silence.
export function applyHistory(reference: PublishReference, history: TravelTimeHistory): PublishReference {
  const summary: HistoricSummary = {};
  const routes: PublishRoute[] = reference.routes.map((route: PublishRoute) => {
    const slots: string[] = reference.shiftSlots[route.shift];
    const limits: [number, number] | undefined = history.limits[route.routeCode];
    const weekdays: Record<string, WeekdayHistory> | undefined = history.statistics[route.routeCode];
    if (!limits || !weekdays) throw new Error(`the saved history has no ${route.routeCode}`);
    summary[route.vms] = Object.fromEntries(
      Object.entries(weekdays).map(([weekday, [averages, variations]]: [string, WeekdayHistory]) => {
        if (averages.length !== slots.length || variations.length !== slots.length) throw new Error(`the saved history of ${route.routeCode} has other slots`);
        const statisticsBySlot: Record<string, SlotStatistics> = {};
        slots.forEach((slot: string, slotIndex: number) => {
          const average: number | null = averages[slotIndex];
          const variation: number | null = variations[slotIndex];
          statisticsBySlot[slot] = {
            ...(average === null ? {} : { average: average / MILLISECONDS_PER_DAY }),
            ...(variation === null ? {} : { variation: variation / VARIATION_SCALE }),
          };
        });
        return [weekday, statisticsBySlot];
      }),
    );
    return { ...route, minimumMinutes: limits[0], maximumMinutes: limits[1] };
  });
  return { ...reference, historyFrom: history.from, historyThrough: history.through, routes, summary };
}
