// When "Modo navidad" is available. Outside this window the mode switches itself off and its switch is hidden,
// but all the festive code stays in the project: it comes back by itself every year when the window opens, and to
// change or force the dates only the constants below need editing.

// First and last day of the festive season, every year (months are 1 to 12). The season crosses the new year:
// it opens on 1 December and closes at the end of 6 January.
const SEASON_START_MONTH: number = 12;
const SEASON_START_DAY: number = 1;
const SEASON_END_MONTH: number = 1;
const SEASON_END_DAY: number = 6;

// Set to true to keep the mode available all year (for testing, or for an unusual date range).
const FORCE_FESTIVE_AVAILABLE: boolean = false;

// True while the festive mode may be used, judged by the user's local date.
export function isFestiveSeasonOpen(now: Date = new Date()): boolean {
  if (FORCE_FESTIVE_AVAILABLE) return true;
  const monthAndDay: number = (now.getMonth() + 1) * 100 + now.getDate();
  const seasonStart: number = SEASON_START_MONTH * 100 + SEASON_START_DAY;
  const seasonEnd: number = SEASON_END_MONTH * 100 + SEASON_END_DAY;
  // The season wraps around the end of the year, so it is "after the start OR before the end".
  return seasonStart <= seasonEnd ? monthAndDay >= seasonStart && monthAndDay <= seasonEnd : monthAndDay >= seasonStart || monthAndDay <= seasonEnd;
}
