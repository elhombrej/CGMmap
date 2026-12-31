// When the signs are updated: every half hour from 16:30 to 20:00, Monday to Friday. The last message would end at 20:30, with
// the evening shift. Holidays are not known here, so on those days the switch has to be turned off by hand.

import { MONTEVIDEO_OFFSET_MILLISECONDS } from "../../travelTimes/timeWindow";

const MINUTE: number = 60000;
const DAY: number = 24 * 60 * MINUTE;
const FIRST_UPDATE_MINUTES: number = 16 * 60 + 30;
const LAST_UPDATE_MINUTES: number = 20 * 60;
const MINUTES_BETWEEN_UPDATES: number = 30;
// Each update is prepared this long before its time. After it, the calculation already looks at the next quarter hour.
const PREPARATION_MILLISECONDS: number = 3 * MINUTE;

export interface SignUpdate {
  // "2026-12-31" and "17:00", in Montevideo.
  day: string;
  slot: string;
  startsAt: number;
  preparesAt: number;
}

// The first update whose time has not come yet; skips weekends.
export function nextSignUpdate(now: number): SignUpdate {
  const today: number = Math.floor((now + MONTEVIDEO_OFFSET_MILLISECONDS) / DAY) * DAY;
  for (let localDay: number = today; ; localDay += DAY) {
    const weekday: number = new Date(localDay).getUTCDay();
    if (weekday === 0 || weekday === 6) continue;
    for (let minutes: number = FIRST_UPDATE_MINUTES; minutes <= LAST_UPDATE_MINUTES; minutes += MINUTES_BETWEEN_UPDATES) {
      const startsAt: number = localDay + minutes * MINUTE - MONTEVIDEO_OFFSET_MILLISECONDS;
      if (startsAt <= now) continue;
      const slot: string = `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
      return { day: new Date(localDay).toISOString().slice(0, 10), slot, startsAt, preparesAt: startsAt - PREPARATION_MILLISECONDS };
    }
  }
}
