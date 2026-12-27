// Detects that a newer version of the app was published to GitHub Pages while this tab is open.
//
// How it works: every build writes dist/version.json ({"version": "x.y.z"}, see the plugin in vite.config.ts).
// This hook reads that file every 2 minutes, and again whenever the tab comes back to the front, and compares
// it with the version this tab was built with (__APP_VERSION__). When they differ, App.tsx shows a persistent
// toast at the top right and the new version loads by itself 60 seconds later (or at once when the tab is in
// the background), so nobody has to ask for it; the toast can also be clicked to load it right away.
// While the operator watches live video (`isHeld`) it waits: the reload would cut the picture, maybe when it matters.
// In development (npm run dev) there is no version.json, so the hook does nothing.

import { useCallback, useEffect, useState } from "react";

const CHECK_INTERVAL_MILLISECONDS: number = 2 * 60 * 1000;
// After reloading, the address keeps "?v=x.y.z" for a moment; this query name is removed on load.
const VERSION_QUERY_NAME: string = "v";

interface PublishedVersionFile {
  version?: string;
}

// How long the "Actualizando…" toast shows before the page reloads on its own.
const AUTOMATIC_RELOAD_DELAY_MILLISECONDS: number = 60 * 1000;
// Remembers which version was already loaded automatically, so a stale cached page cannot cause a reload loop:
// each version is applied by itself once per tab; after that only the toast click applies it.
const AUTOMATIC_RELOAD_STORAGE_KEY: string = "cgm-map-auto-updated-version";

export interface AppUpdate {
  // The newer published version, or null while this tab is current.
  availableVersion: string | null;
  applyUpdate: () => void;
}

// `isHeld`: whether the page must not reload by itself now. The click still works.
export function useAppUpdate(isHeld: boolean): AppUpdate {
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);

  // A reload from applyUpdate adds ?v=…; take it off the address so a bookmark or copy stays clean.
  useEffect(() => {
    const address: URL = new URL(window.location.href);
    if (!address.searchParams.has(VERSION_QUERY_NAME)) return;
    address.searchParams.delete(VERSION_QUERY_NAME);
    window.history.replaceState(window.history.state, "", address.toString());
  }, []);

  useEffect(() => {
    if (import.meta.env.DEV) return;
    let isCancelled: boolean = false;
    const check = async (): Promise<void> => {
      try {
        // The time in the address and "no-store" skip GitHub Pages' 10-minute browser cache.
        const response: Response = await fetch(`${import.meta.env.BASE_URL}version.json?t=${Date.now()}`, { cache: "no-store" });
        if (!response.ok) return;
        const published: PublishedVersionFile = (await response.json()) as PublishedVersionFile;
        if (!isCancelled && published.version && published.version !== __APP_VERSION__) setAvailableVersion(published.version);
      } catch {
        // Offline or a failed request: try again at the next check.
      }
    };
    const checkWhenVisible = (): void => {
      if (document.visibilityState === "visible") void check();
    };
    void check();
    const timer: number = window.setInterval(checkWhenVisible, CHECK_INTERVAL_MILLISECONDS);
    document.addEventListener("visibilitychange", checkWhenVisible);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", checkWhenVisible);
    };
  }, []);

  // Loads the page under a new address (?v=…) so the browser cannot answer with its cached index.html, which
  // would still point at the old build's files.
  const applyUpdate = useCallback((): void => {
    const address: URL = new URL(window.location.href);
    address.searchParams.set(VERSION_QUERY_NAME, availableVersion ?? String(Date.now()));
    window.location.replace(address.toString());
  }, [availableVersion]);

  // The automatic part: once a newer version is known, load it without waiting for a click.
  useEffect(() => {
    if (!availableVersion || isHeld) return;
    const delay: number = document.visibilityState === "visible" ? AUTOMATIC_RELOAD_DELAY_MILLISECONDS : 0;
    const timer: number = window.setTimeout(() => {
      // Remembered only when it reloads, so a wait that is interrupted by `isHeld` starts again later.
      try {
        if (sessionStorage.getItem(AUTOMATIC_RELOAD_STORAGE_KEY) === availableVersion) return;
        sessionStorage.setItem(AUTOMATIC_RELOAD_STORAGE_KEY, availableVersion);
      } catch {
        // Storage blocked: skip the automatic reload and leave the click.
        return;
      }
      applyUpdate();
    }, delay);
    return () => window.clearTimeout(timer);
  }, [availableVersion, applyUpdate, isHeld]);

  return { availableVersion, applyUpdate };
}
