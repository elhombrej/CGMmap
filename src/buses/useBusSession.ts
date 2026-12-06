// Controls the live-bus layer from the sidebar switches. To protect the Montevideo API quota a
// session lasts 40 seconds from the last switch-on, polls every 10 seconds only while the tab is
// visible, and then switches itself off. src/App.tsx calls this hook with the Leaflet map from
// MapView, and src/components/Sidebar.tsx shows the returned status, countdown and counts.
//
// Outside the sessions the hook also fetches quietly once a minute (only while the tab is visible), without
// drawing anything. That keeps the BusHeadingTracker warm, so buses show their direction from the first
// refresh of a session, and gives App the latest positions (`latestBuses`) to suggest camera buses heading to
// an accident or stopped vehicle. `refreshNow` asks for a fresh copy when such an event is opened. Every call
// goes through Apps Script's 8-second shared cache, so the city's API sees no more traffic than before.

import { useCallback, useEffect, useRef, useState } from "react";
import type L from "leaflet";
import { BusHeadingTracker, BusLayer, parseBusFeed, type BusPosition, type ParsedBusFeed } from "./busLayer";
import { fetchApiText } from "../api";

const REFRESH_SECONDS: number = 10;
const SESSION_SECONDS: number = 40;
const BACKGROUND_SECONDS: number = 60;
// The Apps Script cache lasts 8 seconds; asking sooner than this would only return the same copy.
const MINIMUM_REFRESH_GAP_MILLISECONDS: number = 8000;

export interface BusSessionState {
  showAllBuses: boolean;
  showCameraBuses: boolean;
  statusMessage: string;
  isError: boolean;
  secondsLeft: number;
  cameraCount: number;
  allCount: number;
  setShowAllBuses: (isOn: boolean) => void;
  setShowCameraBuses: (isOn: boolean) => void;
  // Positions from the latest fetch (session or background), with headings; empty until the first one.
  latestBuses: BusPosition[];
  latestFetchedAt: number | null;
  // Fetches now unless the last copy is less than 8 seconds old.
  refreshNow: () => void;
  // Limits the camera-bus view to these buses (null: every camera bus).
  setFocusedBusIdentifiers: (identifiers: Set<string> | null) => void;
}

export function useBusSession(map: L.Map | null): BusSessionState {
  const [showAllBuses, setShowAllBusesState] = useState<boolean>(false);
  const [showCameraBuses, setShowCameraBusesState] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [isError, setIsError] = useState<boolean>(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [counts, setCounts] = useState<{ cameraCount: number; allCount: number }>({ cameraCount: 0, allCount: 0 });
  const busLayerReference = useRef<BusLayer | null>(null);
  const headingTrackerReference = useRef<BusHeadingTracker>(new BusHeadingTracker());
  const [latest, setLatest] = useState<{ buses: BusPosition[]; fetchedAt: number | null }>({ buses: [], fetchedAt: null });
  const lastFetchStartedAtReference = useRef<number>(0);
  const sessionEndsAtReference = useRef<number>(0);
  const isActiveReference = useRef<boolean>(false);
  isActiveReference.current = showAllBuses || showCameraBuses;

  // One layer per map instance; it is dropped when the map is recreated.
  useEffect(() => {
    if (!map) return;
    busLayerReference.current = new BusLayer(map);
    return () => {
      busLayerReference.current?.clear();
      busLayerReference.current = null;
    };
  }, [map]);

  useEffect(() => {
    busLayerReference.current?.setVisibility(showAllBuses, showCameraBuses);
  }, [showAllBuses, showCameraBuses]);

  // One fetch, shared by the background timer, `refreshNow` and the sessions. It always feeds the heading
  // tracker and `latestBuses`; it only draws on the map while a session is on. Skipped while the tab is
  // hidden unless forced (first poll of a session and coming back to the tab).
  const fetchBuses = useCallback(async (isForced: boolean): Promise<void> => {
    if (document.hidden && !isForced) return;
    lastFetchStartedAtReference.current = Date.now();
    try {
      const text: string = await fetchApiText("bus");
      const parsedFeed: ParsedBusFeed = parseBusFeed(JSON.parse(text));
      if (parsedFeed.rawCount && !parsedFeed.buses.length) throw new Error("formato inesperado, campos: " + parsedFeed.sampleKeys.join(", "));
      headingTrackerReference.current.apply(parsedFeed.buses);
      setLatest({ buses: parsedFeed.buses, fetchedAt: Date.now() });
      if (!isActiveReference.current) return; // background fetch, or the session ended while it was in flight
      busLayerReference.current?.update(parsedFeed.buses);
      setCounts(busLayerReference.current?.counts() ?? { cameraCount: 0, allCount: 0 });
      const cameraCount: number = parsedFeed.buses.filter((bus) => bus.hasCamera).length;
      setStatusMessage(`${parsedFeed.buses.length} buses · ${cameraCount} con cámara`);
      setIsError(false);
    } catch (error) {
      if (!isActiveReference.current) return; // a failed background fetch is retried next minute without bothering anyone
      setStatusMessage("No se pudo cargar: " + (error instanceof Error ? error.message : String(error)));
      setIsError(true);
    }
  }, []);

  // A session poll: only while a session is on.
  const loadBuses = useCallback(async (isForced: boolean): Promise<void> => {
    if (!isActiveReference.current) return;
    await fetchBuses(isForced);
  }, [fetchBuses]);

  const setFocusedBusIdentifiers = useCallback((identifiers: Set<string> | null): void => {
    busLayerReference.current?.setIdentifierFilter(identifiers);
  }, []);

  const refreshNow = useCallback((): void => {
    if (Date.now() - lastFetchStartedAtReference.current < MINIMUM_REFRESH_GAP_MILLISECONDS) return;
    void fetchBuses(true);
  }, [fetchBuses]);

  // The quiet background fetch: once at start and then every minute, unless a session is already polling.
  useEffect(() => {
    const backgroundFetch = (): void => {
      if (isActiveReference.current) return;
      if (Date.now() - lastFetchStartedAtReference.current < MINIMUM_REFRESH_GAP_MILLISECONDS) return;
      void fetchBuses(false);
    };
    // A tab that was hidden skipped its background fetches; catch up as soon as it is shown again.
    const handleVisibilityChange = (): void => {
      if (!document.hidden && Date.now() - lastFetchStartedAtReference.current > BACKGROUND_SECONDS * 1000) backgroundFetch();
    };
    backgroundFetch();
    const timer: number = window.setInterval(backgroundFetch, BACKGROUND_SECONDS * 1000);
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [fetchBuses]);

  const stopSession = useCallback((message: string): void => {
    setShowAllBusesState(false);
    setShowCameraBusesState(false);
    busLayerReference.current?.clear();
    setCounts({ cameraCount: 0, allCount: 0 });
    setSecondsLeft(0);
    setStatusMessage(message);
    setIsError(false);
  }, []);

  const startSession = useCallback((): void => {
    sessionEndsAtReference.current = Date.now() + SESSION_SECONDS * 1000;
    setSecondsLeft(SESSION_SECONDS);
    setStatusMessage("Cargando…");
    // State updates are asynchronous; mark active now so the first poll is not skipped.
    isActiveReference.current = true;
    void loadBuses(true);
  }, [loadBuses]);

  // While a session runs: poll every 10 s and count down every second.
  const isActive: boolean = showAllBuses || showCameraBuses;
  useEffect(() => {
    if (!isActive) return;
    const pollTimer: number = window.setInterval(() => void loadBuses(false), REFRESH_SECONDS * 1000);
    const countdownTimer: number = window.setInterval(() => {
      const remaining: number = Math.ceil((sessionEndsAtReference.current - Date.now()) / 1000);
      if (remaining <= 0) stopSession("Apagado automáticamente (40 s)");
      else setSecondsLeft(remaining);
    }, 1000);
    const handleVisibilityChange = (): void => {
      if (!document.hidden) void loadBuses(true);
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(pollTimer);
      window.clearInterval(countdownTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isActive, loadBuses, stopSession]);

  // Each switch-on restarts the 40-second session; switching the last one off ends it.
  const setShowAllBuses = useCallback((isOn: boolean): void => {
    setShowAllBusesState(isOn);
    if (isOn) startSession();
    else if (!showCameraBuses) stopSession("");
  }, [showCameraBuses, startSession, stopSession]);

  const setShowCameraBuses = useCallback((isOn: boolean): void => {
    setShowCameraBusesState(isOn);
    if (isOn) startSession();
    else if (!showAllBuses) stopSession("");
  }, [showAllBuses, startSession, stopSession]);

  return {
    showAllBuses, showCameraBuses, statusMessage, isError, secondsLeft, ...counts, setShowAllBuses, setShowCameraBuses,
    latestBuses: latest.buses, latestFetchedAt: latest.fetchedAt, refreshNow, setFocusedBusIdentifiers,
  };
}
