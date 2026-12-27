// Keeps the buses with cameras up to date: which ones exist, which are connected and where they are, and draws the
// connected ones on the map. src/App.tsx calls this hook with the Leaflet map and passes the result to
// src/components/BusCamerasDrawer.tsx, which has the sign-in form, the list and the videos.
//
// The platform has its own users, separate from the map's sign-in, so nothing is asked of its server until the
// operator signs in. The password is never kept; only the session key is, until the browser tab closes.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type L from "leaflet";
import { BusHeadingTracker, BusLayer, type BusPosition } from "../buses/busLayer";
import { formatClockTime } from "../format";
import {
  BusCameraRefusedError, fetchCameraBuses, fetchCameraBusPositions, fetchConnectedIdentifiers, signInToBusCameras,
  type CameraBus, type CameraBusPosition,
} from "./busCameraApi";

const REFRESH_MILLISECONDS: number = 15000;
const SESSION_KEY_STORAGE_NAME: string = "cgm-bus-camera-session";

// A bus with a camera as the drawer lists it.
export interface CameraBusStatus extends CameraBus {
  isConnected: boolean;
  coordinates: [number, number] | null;
  measuredAt: number;
  heading: number | null;
  speed: number | null;
}

export interface BusCameras {
  // Null until the operator signs in, and again when the platform ends the session.
  sessionKey: string | null;
  // Connected buses first, then by name.
  buses: CameraBusStatus[];
  hasLoaded: boolean;
  errorMessage: string;
  // Rejects with a message for the operator when the user or password is wrong or the server cannot be reached.
  signIn: (userName: string, password: string) => Promise<void>;
  signOut: () => void;
}

function readStoredSessionKey(): string | null {
  try {
    return sessionStorage.getItem(SESSION_KEY_STORAGE_NAME);
  } catch {
    return null; // storage blocked: the operator signs in again after a reload
  }
}

function storeSessionKey(sessionKey: string | null): void {
  try {
    if (sessionKey) sessionStorage.setItem(SESSION_KEY_STORAGE_NAME, sessionKey);
    else sessionStorage.removeItem(SESSION_KEY_STORAGE_NAME);
  } catch {
    // Storage blocked: the session simply does not survive a reload.
  }
}

// "COETC-0022" → company "COETC", fleet number "22", the way the city's feed writes them (src/buses/busLayer.ts).
export function splitBusLabel(label: string): { company: string; fleetNumber: string } {
  const match: RegExpMatchArray | null = label.match(/^(.*\D)-0*(\d+)$/);
  return match ? { company: match[1], fleetNumber: match[2] } : { company: "", fleetNumber: label };
}

// How a camera bus is found among the city's buses: "COETC 22".
export function cityBusKey(company: string, fleetNumber: string): string {
  return `${company.toUpperCase()} ${fleetNumber}`;
}

// The platform hears from each bus about once a minute, and the city's feed at other moments. The newer of the two
// positions is used, so a bus moves on the map more often than with the platform alone.
function withNewestPosition(bus: CameraBusStatus, cityBusesByKey: Map<string, BusPosition>): CameraBusStatus {
  if (!bus.isConnected) return bus;
  const { company, fleetNumber } = splitBusLabel(bus.label);
  const cityBus: BusPosition | undefined = cityBusesByKey.get(cityBusKey(company, fleetNumber));
  // A time in the future is a wrong clock, not a newer position.
  if (!cityBus || cityBus.reportedAt <= bus.measuredAt || cityBus.reportedAt > Date.now() + 60000) return bus;
  return { ...bus, coordinates: cityBus.coordinates, measuredAt: cityBus.reportedAt, speed: cityBus.speed, heading: cityBus.heading };
}

// "COETC-0022 · 25 km/h · posición de las 15:18", the tooltip on the map.
function describeCameraBus(bus: BusPosition): string {
  return [String(bus.busNumber), bus.speed === null ? "" : `${Math.round(bus.speed)} km/h`, bus.reportedAt ? `posición de las ${formatClockTime(bus.reportedAt)}` : ""].filter(Boolean).join(" · ");
}

// Shapes a camera bus like the city's buses, so both are drawn by the same BusLayer.
function toBusPosition(bus: CameraBusStatus, coordinates: [number, number]): BusPosition {
  return {
    identifier: bus.identifier,
    busNumber: bus.label,
    ...splitBusLabel(bus.label),
    coordinates,
    line: "", origin: "", destination: "", subline: "",
    speed: bus.speed,
    reportedAt: bus.measuredAt,
    heading: null,
  };
}

// `isDrawerOpen` and `showOnMap` say whether anyone is looking; with both off the server is left alone.
// `onOpenBus` receives the identifier of a bus clicked on the map. `cityBusesByKey` are the buses of the city's feed
// (src/buses/useBusSession.ts) under their cityBusKey.
export function useBusCameras(
  map: L.Map | null, isDrawerOpen: boolean, showOnMap: boolean, cityBusesByKey: Map<string, BusPosition>, onOpenBus: (identifier: string) => void,
): BusCameras {
  const [sessionKey, setSessionKey] = useState<string | null>(readStoredSessionKey);
  const [platformBuses, setPlatformBuses] = useState<CameraBusStatus[]>([]);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const headingTrackerReference = useRef<BusHeadingTracker>(new BusHeadingTracker());
  const layerReference = useRef<BusLayer | null>(null);
  // The layer lives as long as the map, so it calls whatever handler is current.
  const onOpenBusReference = useRef<(identifier: string) => void>(onOpenBus);
  onOpenBusReference.current = onOpenBus;

  // One layer per map instance; it is dropped when the map is recreated.
  useEffect(() => {
    if (!map) return;
    const layer: BusLayer = new BusLayer(map, { markerClassName: "has-camera", describe: describeCameraBus, onBusClick: (bus: BusPosition) => onOpenBusReference.current(bus.identifier) });
    layerReference.current = layer;
    return () => {
      layer.clear();
      layerReference.current = null;
    };
  }, [map]);

  const changeSession = useCallback((nextSessionKey: string | null): void => {
    storeSessionKey(nextSessionKey);
    setSessionKey(nextSessionKey);
    setPlatformBuses([]);
    setHasLoaded(false);
    setErrorMessage("");
  }, []);

  const signIn = useCallback(async (userName: string, password: string): Promise<void> => {
    try {
      changeSession(await signInToBusCameras(userName, password));
    } catch (error) {
      if (error instanceof BusCameraRefusedError) throw new Error(`Usuario o contraseña incorrectos, o sin permiso para este servicio (código ${error.code})`);
      throw error;
    }
  }, [changeSession]);

  const signOut = useCallback((): void => changeSession(null), [changeSession]);

  // Reads the list once per session and the connected buses and their positions every REFRESH_MILLISECONDS, while
  // the tab is visible. Each round waits for the one before, so a slow server never gets piled-up requests.
  const isWatching: boolean = isDrawerOpen || showOnMap;
  useEffect(() => {
    if (!sessionKey || !isWatching) return;
    let isCancelled: boolean = false;
    let timer: number = 0;
    let knownBuses: CameraBus[] | null = null;

    const refresh = async (): Promise<void> => {
      if (!document.hidden) {
        try {
          knownBuses = knownBuses ?? (await fetchCameraBuses(sessionKey));
          const connectedIdentifiers: Set<string> = new Set(await fetchConnectedIdentifiers(sessionKey));
          const connectedBuses: CameraBus[] = knownBuses.filter((bus: CameraBus) => connectedIdentifiers.has(bus.identifier));
          const positions: CameraBusPosition[] = await fetchCameraBusPositions(sessionKey, connectedBuses.map((bus: CameraBus) => bus.identifier));
          if (isCancelled) return;
          const positionsByIdentifier: Map<string, CameraBusPosition> = new Map(positions.map((position: CameraBusPosition) => [position.identifier, position]));
          setPlatformBuses(
            knownBuses
              .map((bus: CameraBus) => ({
                coordinates: null, measuredAt: 0, heading: null, speed: null,
                ...positionsByIdentifier.get(bus.identifier),
                ...bus,
                isConnected: connectedIdentifiers.has(bus.identifier),
              }))
              .sort((first: CameraBusStatus, second: CameraBusStatus) => Number(second.isConnected) - Number(first.isConnected) || first.label.localeCompare(second.label, "es", { numeric: true })),
          );
          setHasLoaded(true);
          setErrorMessage("");
        } catch (error) {
          if (isCancelled) return;
          if (error instanceof BusCameraRefusedError) {
            // The key stopped working: back to the sign-in form, saying why.
            changeSession(null);
            setErrorMessage(`La sesión de cámaras se cerró (código ${error.code}). Ingresá de nuevo.`);
            return;
          }
          setErrorMessage(error instanceof Error ? error.message : String(error));
        }
      }
      if (!isCancelled) timer = window.setTimeout(() => void refresh(), REFRESH_MILLISECONDS);
    };

    void refresh();
    return () => {
      isCancelled = true;
      window.clearTimeout(timer);
    };
  }, [sessionKey, isWatching, changeSession]);

  const buses: CameraBusStatus[] = useMemo(() => platformBuses.map((bus: CameraBusStatus) => withNewestPosition(bus, cityBusesByKey)), [platformBuses, cityBusesByKey]);

  // Draws the connected buses whenever they change; an empty list (signed out) clears the map.
  useEffect(() => {
    const layer: BusLayer | null = layerReference.current;
    if (!layer) return;
    const busPositions: BusPosition[] = buses.flatMap((bus: CameraBusStatus) => (bus.isConnected && bus.coordinates ? [toBusPosition(bus, bus.coordinates)] : []));
    // The direction worked out from the movement is the fallback: a moving bus reports its own.
    headingTrackerReference.current.apply(busPositions);
    const busesByIdentifier: Map<string, CameraBusStatus> = new Map(buses.map((bus: CameraBusStatus) => [bus.identifier, bus]));
    busPositions.forEach((busPosition: BusPosition) => {
      const bus: CameraBusStatus | undefined = busesByIdentifier.get(busPosition.identifier);
      if (bus?.speed && bus.heading !== null) busPosition.heading = bus.heading;
    });
    layer.update(busPositions);
    layer.setVisibility(showOnMap);
  }, [buses, showOnMap, map]);

  // The same object until something changes, so the drawer is not rendered again with every update of the page.
  return useMemo(() => ({ sessionKey, buses, hasLoaded, errorMessage, signIn, signOut }), [sessionKey, buses, hasLoaded, errorMessage, signIn, signOut]);
}
