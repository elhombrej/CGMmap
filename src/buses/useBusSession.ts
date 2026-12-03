// Controls the live-bus layer from the sidebar switches. To protect the Montevideo API quota a
// session lasts 40 seconds from the last switch-on, polls every 10 seconds only while the tab is
// visible, and then switches itself off. src/App.tsx calls this hook with the Leaflet map from
// MapView, and src/components/Sidebar.tsx shows the returned status, countdown and counts.

import { useCallback, useEffect, useRef, useState } from "react";
import type L from "leaflet";
import { BusLayer, parseBusFeed, type ParsedBusFeed } from "./busLayer";

const REFRESH_SECONDS: number = 10;
const SESSION_SECONDS: number = 40;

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
}

export function useBusSession(map: L.Map | null): BusSessionState {
  const [showAllBuses, setShowAllBusesState] = useState<boolean>(false);
  const [showCameraBuses, setShowCameraBusesState] = useState<boolean>(false);
  const [statusMessage, setStatusMessage] = useState<string>("");
  const [isError, setIsError] = useState<boolean>(false);
  const [secondsLeft, setSecondsLeft] = useState<number>(0);
  const [counts, setCounts] = useState<{ cameraCount: number; allCount: number }>({ cameraCount: 0, allCount: 0 });
  const busLayerReference = useRef<BusLayer | null>(null);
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

  // One poll. Skipped while the tab is hidden unless forced (first poll and coming back to the tab).
  const loadBuses = useCallback(async (isForced: boolean): Promise<void> => {
    if (!isActiveReference.current || (document.hidden && !isForced)) return;
    try {
      const response: Response = await fetch("/api/bus", { cache: "no-store" });
      const text: string = await response.text();
      if (!response.ok) throw new Error(text.slice(0, 160) || `HTTP ${response.status}`);
      if (!isActiveReference.current) return; // the session ended while the request was in flight
      const parsedFeed: ParsedBusFeed = parseBusFeed(JSON.parse(text));
      if (parsedFeed.rawCount && !parsedFeed.buses.length) throw new Error("formato inesperado, campos: " + parsedFeed.sampleKeys.join(", "));
      busLayerReference.current?.update(parsedFeed.buses);
      setCounts(busLayerReference.current?.counts() ?? { cameraCount: 0, allCount: 0 });
      const cameraCount: number = parsedFeed.buses.filter((bus) => bus.hasCamera).length;
      setStatusMessage(`${parsedFeed.buses.length} buses · ${cameraCount} con cámara`);
      setIsError(false);
    } catch (error) {
      setStatusMessage("No se pudo cargar: " + (error instanceof Error ? error.message : String(error)));
      setIsError(true);
    }
  }, []);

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

  return { showAllBuses, showCameraBuses, statusMessage, isError, secondsLeft, ...counts, setShowAllBuses, setShowCameraBuses };
}
