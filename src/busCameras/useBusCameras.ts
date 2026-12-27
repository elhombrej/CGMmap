// Keeps the buses with cameras up to date: which ones exist, which are connected and where they are, and draws the
// connected ones on the map. src/App.tsx calls this hook with the Leaflet map and passes the result to
// src/components/BusCamerasDrawer.tsx, which has the sign-in form, the list and the videos.
//
// The platform has its own users, separate from the map's sign-in, so nothing is asked of its server until the
// operator signs in. The password is never kept; only the session key is, until the browser tab closes.

import { useCallback, useEffect, useRef, useState } from "react";
import type L from "leaflet";
import { BusHeadingTracker, BusLayer, type BusPosition } from "../buses/busLayer";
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

// Shapes a camera bus like the city's buses, so both are drawn by the same BusLayer.
function toBusPosition(bus: CameraBusStatus, coordinates: [number, number]): BusPosition {
  return {
    identifier: bus.identifier,
    busNumber: bus.label,
    ...splitBusLabel(bus.label),
    coordinates,
    line: "", origin: "", destination: "", subline: "",
    speed: null,
    reportedAt: 0,
    heading: null,
  };
}

// `isDrawerOpen` and `showOnMap` say whether anyone is looking; with both off the server is left alone.
// `onOpenBus` receives the identifier of a bus clicked on the map.
export function useBusCameras(map: L.Map | null, isDrawerOpen: boolean, showOnMap: boolean, onOpenBus: (identifier: string) => void): BusCameras {
  const [sessionKey, setSessionKey] = useState<string | null>(readStoredSessionKey);
  const [buses, setBuses] = useState<CameraBusStatus[]>([]);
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
    const layer: BusLayer = new BusLayer(map, { markerClassName: "has-camera", onBusClick: (bus: BusPosition) => onOpenBusReference.current(bus.identifier) });
    layerReference.current = layer;
    return () => {
      layer.clear();
      layerReference.current = null;
    };
  }, [map]);

  const changeSession = useCallback((nextSessionKey: string | null): void => {
    storeSessionKey(nextSessionKey);
    setSessionKey(nextSessionKey);
    setBuses([]);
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
          const coordinatesByIdentifier: Map<string, [number, number]> = new Map(positions.map((position: CameraBusPosition) => [position.identifier, position.coordinates]));
          setBuses(
            knownBuses
              .map((bus: CameraBus) => ({ ...bus, isConnected: connectedIdentifiers.has(bus.identifier), coordinates: coordinatesByIdentifier.get(bus.identifier) ?? null }))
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

  // Draws the connected buses whenever they change; an empty list (signed out) clears the map.
  useEffect(() => {
    const layer: BusLayer | null = layerReference.current;
    if (!layer) return;
    const busPositions: BusPosition[] = buses.flatMap((bus: CameraBusStatus) => (bus.coordinates ? [toBusPosition(bus, bus.coordinates)] : []));
    headingTrackerReference.current.apply(busPositions);
    layer.update(busPositions);
    layer.setVisibility(showOnMap);
  }, [buses, showOnMap, map]);

  return { sessionKey, buses, hasLoaded, errorMessage, signIn, signOut };
}
