// "Recientes" in the notifications drawer (src/components/AlertsDrawer.tsx) is each operator's own inbox: every
// notification of every source stays there until that operator clears it with "Listo" (or "Limpiar todo"). What
// was cleared is remembered only in this browser's localStorage, so clearing never changes what other operators
// see, and it survives a reload.
//
// Each item has a key that changes when the thing happens again, so a new occurrence comes back to the inbox:
// - Waze: "waze:<report id>", one per report of the incident (src/waze/eventGroups.ts); clearing clears them all.
// - Camera bus on its way to an incident: "bus:<report id>:<bus id>", so the next bus shows again. For a controller that is
//   down, "bus:controller:<id>:<bus id>", forgotten like the controller's own key.
// - First video of an incident marked "No ubicable": "video:<report id>".
// - Slow traffic: "slow:<Waze id>:<when it was first seen>", so the same street on another occasion shows again.
// - Traffic-light sheet: "tl:<report key>" (one per sheet row).
// - Acyclica sensor: "sensor:<id>:<last report time>" (the last report is frozen while it is down, and different
//   the next time it goes down).
// - Omnia controller: "controller:<id>:<status>". App forgets the cleared key once the controller is back in "On"
//   (forgetControllersBackOn), so a later failure shows again.
// - Announcement of the app: "news:<name>".
// Cleared keys older than a few days are dropped on load, so the stored list stays small. The ones of announcements are
// kept: an announcement does not end by itself, so it would come back.

import { useCallback, useEffect, useState } from "react";

const STORAGE_KEY: string = "cgm-recientes-cleared-v1";
const KEEP_MILLISECONDS: number = 3 * 24 * 3600000;
const NEWS_PREFIX: string = "news:";

// Cleared item key → when it was cleared.
type ClearedRecents = Record<string, number>;

function loadCleared(): ClearedRecents {
  try {
    const stored: ClearedRecents = JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") as ClearedRecents;
    const oldest: number = Date.now() - KEEP_MILLISECONDS;
    return Object.fromEntries(Object.entries(stored).filter(([key, clearedAt]) => typeof clearedAt === "number" && (clearedAt > oldest || key.startsWith(NEWS_PREFIX))));
  } catch {
    return {};
  }
}

export interface ClearedRecentsState {
  isCleared: (key: string) => boolean;
  // Clears the given items from this operator's inbox.
  clear: (keys: string[]) => void;
  // Forgets cleared keys that start with any of these prefixes, so those things show again when they happen.
  forgetPrefixes: (prefixes: string[]) => void;
}

export function useClearedRecents(): ClearedRecentsState {
  const [cleared, setCleared] = useState<ClearedRecents>(loadCleared);

  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(cleared));
    } catch {
      // Storage full or blocked: the inbox still works until the page is reloaded.
    }
  }, [cleared]);

  const isCleared = useCallback((key: string): boolean => key in cleared, [cleared]);
  const clear = useCallback((keys: string[]): void => {
    if (!keys.length) return;
    const now: number = Date.now();
    setCleared((previous: ClearedRecents) => ({ ...previous, ...Object.fromEntries(keys.map((key: string) => [key, now])) }));
  }, []);
  const forgetPrefixes = useCallback((prefixes: string[]): void => {
    if (!prefixes.length) return;
    setCleared((previous: ClearedRecents) => {
      const kept: Array<[string, number]> = Object.entries(previous).filter(([key]) => !prefixes.some((prefix: string) => key.startsWith(prefix)));
      return kept.length === Object.keys(previous).length ? previous : Object.fromEntries(kept);
    });
  }, []);

  return { isCleared, clear, forgetPrefixes };
}

// The inbox key of each kind of item (see the header).
export const recentKeys = {
  waze: (identifier: string): string => `waze:${identifier}`,
  busNotice: (reportIdentifier: string, busIdentifier: string): string => `bus:${reportIdentifier}:${busIdentifier}`,
  video: (reportIdentifier: string): string => `video:${reportIdentifier}`,
  slowTraffic: (identifier: string, firstSeenAt: number): string => `slow:${identifier}:${firstSeenAt}`,
  trafficLight: (reportKey: string): string => `tl:${reportKey}`,
  sensor: (identifier: number, lastReport: number): string => `sensor:${identifier}:${lastReport}`,
  controller: (identifier: string, status: string): string => `controller:${identifier}:${status}`,
  news: (name: string): string => `${NEWS_PREFIX}${name}`,
  controllerPrefix: (identifier: string): string => `controller:${identifier}:`,
  controllerBusPrefix: (identifier: string): string => `bus:controller:${identifier}:`,
};
