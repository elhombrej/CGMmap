// Keeps the buses with cameras up to date: which ones exist, which are connected and where they are, and draws them
// on the map: all of them, only those on their way to the selected incident (src/busCameras/approachingBuses.ts), or
// both. src/App.tsx calls this hook with the Leaflet map and passes the result to src/components/Sidebar.tsx, which
// has the options and the sign-in form, and to src/components/BusCamerasDrawer.tsx, which has the videos.
//
// The platform has its own users, separate from the map's sign-in, so nothing is asked of its server until the
// operator signs in. The password is never kept; only the session key is, until the browser tab closes.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import type { LatitudeLongitude } from "../../shared/types";
import { BusHeadingTracker, BusLayer, toTitleCase, type BusPosition } from "../buses/busLayer";
import { formatClockTime } from "../format";
import { recordDiagnostic, recordRepeatedDiagnostic } from "../diagnosticLog";
import { fetchTransportRoutePaths, type TransportRoutePath } from "../transport/transportLines";
import { findApproachingBuses, findPathOfBus, hasCurrentLine } from "./approachingBuses";
import {
  BusCameraRefusedError, canReachBusCameraServer, fetchCameraBuses, fetchCameraBusPositions, fetchConnectedIdentifiers, signInToBusCameras,
  type CameraBus, type CameraBusPosition,
} from "./busCameraApi";

// Each bus reports about once a minute, every one at its own second, so asking often shows each report soon.
const REFRESH_MILLISECONDS: number = 5000;
// The city's feed comes through Apps Script, whose shared copy lasts 8 seconds.
const CITY_REFRESH_MILLISECONDS: number = 10000;
const ACCESS_RETRY_MILLISECONDS: number = 60000;
const SESSION_KEY_STORAGE_NAME: string = "cgm-bus-camera-session";

// A bus with a camera and its latest state.
export interface CameraBusStatus extends CameraBus {
  isConnected: boolean;
  coordinates: [number, number] | null;
  measuredAt: number;
  heading: number | null;
  speed: number | null;
  // The city's record of the same bus, which knows its line; null when it is missing or old.
  cityBus: BusPosition | null;
}

// What to tell the operator about the buses on their way to the incident.
export interface ApproachingBusesSummary {
  message: string;
  isError: boolean;
}

export interface BusCameras {
  // Null until the operator signs in, and again when the platform ends the session.
  sessionKey: string | null;
  // Every bus of the platform. They keep their last state while nothing is being shown.
  buses: CameraBusStatus[];
  // Whether the positions are being refreshed now.
  isWatching: boolean;
  approachingSummary: ApproachingBusesSummary;
  // Why the route of the chosen bus is not drawn; "" when it is, or while it loads.
  routeProblem: string;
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
  if (cityBus && hasCurrentLine(cityBus)) bus = { ...bus, cityBus };
  // A time in the future is a wrong clock, not a newer position.
  if (!cityBus || cityBus.reportedAt <= bus.measuredAt || cityBus.reportedAt > Date.now() + 60000) return bus;
  return { ...bus, coordinates: cityBus.coordinates, measuredAt: cityBus.reportedAt, speed: cityBus.speed, heading: cityBus.heading };
}

// "850 m" or "2,4 km".
function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.max(10, Math.round(meters / 10) * 10)} m` : `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
}

// "COETC-0022 · 409 → Hospital · a 850 m del punto · 25 km/h · posición de las 15:18", the tooltip on the map.
function describeCameraBus(bus: BusPosition, distanceLeft: number | undefined): string {
  const route: string = bus.line ? `${bus.line}${bus.destination ? ` → ${toTitleCase(bus.destination)}` : ""}` : "";
  return [String(bus.busNumber), route, distanceLeft === undefined ? "" : `a ${formatDistance(distanceLeft)} del punto`, bus.speed === null ? "" : `${Math.round(bus.speed)} km/h`, bus.reportedAt ? `posición de las ${formatClockTime(bus.reportedAt)}` : ""].filter(Boolean).join(" · ");
}

// Shapes a camera bus like the city's buses, so both are drawn by the same BusLayer.
function toBusPosition(bus: CameraBusStatus, coordinates: [number, number]): BusPosition {
  return {
    identifier: bus.identifier,
    busNumber: bus.label,
    ...splitBusLabel(bus.label),
    coordinates,
    line: bus.cityBus?.line ?? "",
    variantCode: bus.cityBus?.variantCode ?? "",
    origin: bus.cityBus?.origin ?? "",
    destination: bus.cityBus?.destination ?? "",
    subline: bus.cityBus?.subline ?? "",
    speed: bus.speed,
    reportedAt: bus.measuredAt,
    heading: null,
  };
}

// Whether this computer reaches the camera server; src/App.tsx hides everything about these buses while it does not.
// It is checked when the page opens and, until it works, every ACCESS_RETRY_MILLISECONDS. `isInsideNetwork` is
// whether another server of the Intendencia's network already answered.
export function useBusCameraAccess(isInsideNetwork: boolean): boolean {
  const [hasAccess, setHasAccess] = useState<boolean>(false);
  useEffect(() => {
    if (hasAccess) return;
    let isCancelled: boolean = false;
    let timer: number = 0;
    const check = async (): Promise<void> => {
      const isReachable: boolean = !document.hidden && (await canReachBusCameraServer(isInsideNetwork));
      if (isCancelled) return;
      if (isReachable) setHasAccess(true);
      else timer = window.setTimeout(() => void check(), ACCESS_RETRY_MILLISECONDS);
    };
    void check();
    return () => {
      isCancelled = true;
      window.clearTimeout(timer);
    };
  }, [hasAccess, isInsideNetwork]);
  return hasAccess;
}

export interface BusCamerasOptions {
  // "Buses OTTO", the switch of the layer. Off: nothing is drawn or asked of the server.
  isOn: boolean;
  // The two independent options of the layer: every connected bus, and the ones on their way to `incidentPoint`.
  showAll: boolean;
  showApproaching: boolean;
  // Where the selected incident is, or null when none is selected. Must be the same object until it moves.
  incidentPoint: LatitudeLongitude | null;
  // The bus whose route is drawn, or null for none.
  routeBusIdentifier: string | null;
  // The buses of the city's feed (src/buses/useBusSession.ts) under their cityBusKey, and how to ask for new ones.
  cityBusesByKey: Map<string, BusPosition>;
  refreshCityBuses: () => void;
  // Receives the bus clicked on the map.
  onOpenBus: (bus: CameraBus) => void;
}

// The dotted route of the chosen bus, in the colour of the camera buses.
const ROUTE_LINE_STYLE: L.PolylineOptions = { color: "#7c3aed", weight: 5, opacity: 0.85, dashArray: "0 10", lineCap: "round", interactive: false };
// How far from the bus its route may pass: the position of a bus is less exact than the drawing.
const ROUTE_REACH_METERS: number = 40;

const NO_APPROACHING_BUSES: Map<string, number> = new Map();

export function useBusCameras(map: L.Map | null, options: BusCamerasOptions): BusCameras {
  const { isOn, showAll, incidentPoint, cityBusesByKey, refreshCityBuses, onOpenBus } = options;
  const [sessionKey, setSessionKey] = useState<string | null>(readStoredSessionKey);
  const [platformBuses, setPlatformBuses] = useState<CameraBusStatus[]>([]);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const headingTrackerReference = useRef<BusHeadingTracker>(new BusHeadingTracker());
  const layerReference = useRef<BusLayer | null>(null);
  // The layer lives as long as the map, so it calls whatever handler is current.
  const onOpenBusReference = useRef<(bus: CameraBus) => void>(onOpenBus);
  onOpenBusReference.current = onOpenBus;
  const platformBusesReference = useRef<CameraBusStatus[]>([]);
  platformBusesReference.current = platformBuses;

  // The meters left to the incident of each bus on its way, for the layer's colour and tooltip.
  const approachingReference = useRef<Map<string, number>>(NO_APPROACHING_BUSES);

  // One layer per map instance; it is dropped when the map is recreated.
  useEffect(() => {
    if (!map) return;
    const layer: BusLayer = new BusLayer(map, { markerClassName: "has-camera",
      describe: (bus: BusPosition) => describeCameraBus(bus, approachingReference.current.get(bus.identifier)),
      isHighlighted: (bus: BusPosition) => approachingReference.current.has(bus.identifier),
      onBusClick: ({ identifier }: BusPosition) => {
        const bus: CameraBusStatus | undefined = platformBusesReference.current.find((candidate: CameraBusStatus) => candidate.identifier === identifier);
        if (bus) onOpenBusReference.current({ identifier, label: bus.label, channelCount: bus.channelCount });
      },
    });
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
  const approachPoint: LatitudeLongitude | null = isOn && options.showApproaching ? incidentPoint : null;
  const isWatching: boolean = Boolean(sessionKey) && isOn && (showAll || approachPoint !== null);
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
            knownBuses.map((bus: CameraBus) => ({
              coordinates: null, measuredAt: 0, heading: null, speed: null, cityBus: null,
              ...positionsByIdentifier.get(bus.identifier),
              ...bus,
              isConnected: connectedIdentifiers.has(bus.identifier),
            })),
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

  // While the buses are watched, the city's feed is asked for as often as it brings something new: it gives the line
  // of each bus and positions between two reports of the platform.
  useEffect(() => {
    if (!isWatching) return;
    const refresh = (): void => {
      if (!document.hidden) refreshCityBuses();
    };
    refresh();
    const timer: number = window.setInterval(refresh, CITY_REFRESH_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [isWatching, refreshCityBuses]);

  // The routes that pass by the incident, asked for once per incident.
  const [pointRoutes, setPointRoutes] = useState<{ point: LatitudeLongitude; routes: TransportRoutePath[]; hasFailed: boolean } | null>(null);
  const routesPoint: LatitudeLongitude | null = isWatching ? approachPoint : null;
  useEffect(() => {
    if (!routesPoint) return;
    let isCancelled: boolean = false;
    fetchTransportRoutePaths(routesPoint)
      .then((routes: TransportRoutePath[]) => {
        if (!isCancelled) setPointRoutes({ point: routesPoint, routes, hasFailed: false });
      })
      .catch((error: unknown) => {
        recordDiagnostic(`recorridos por el punto: ${String(error)}`);
        if (!isCancelled) setPointRoutes({ point: routesPoint, routes: [], hasFailed: true });
      });
    return () => {
      isCancelled = true;
    };
  }, [routesPoint]);

  // The connected buses in the shape the map draws, with their direction.
  const busPositions: BusPosition[] = useMemo(() => {
    const positions: BusPosition[] = buses.flatMap((bus: CameraBusStatus) => (bus.isConnected && bus.coordinates ? [toBusPosition(bus, bus.coordinates)] : []));
    // The direction worked out from the movement is the fallback: a moving bus reports its own.
    headingTrackerReference.current.apply(positions);
    const busesByIdentifier: Map<string, CameraBusStatus> = new Map(buses.map((bus: CameraBusStatus) => [bus.identifier, bus]));
    positions.forEach((position: BusPosition) => {
      const bus: CameraBusStatus | undefined = busesByIdentifier.get(position.identifier);
      if (bus?.speed && bus.heading !== null) position.heading = bus.heading;
    });
    return positions;
  }, [buses]);

  // An answer for an incident selected before is not used for the new one.
  const currentRoutes = pointRoutes && pointRoutes.point === routesPoint ? pointRoutes : null;
  const approachingBuses: Map<string, number> = useMemo(
    () => (currentRoutes?.routes.length ? findApproachingBuses(busPositions.filter((bus: BusPosition) => bus.line), [...cityBusesByKey.values()], currentRoutes.routes, currentRoutes.point) : NO_APPROACHING_BUSES),
    [busPositions, cityBusesByKey, currentRoutes],
  );

  // Draws the buses the options ask for whenever anything changes; an empty list (signed out) clears the map.
  useEffect(() => {
    const layer: BusLayer | null = layerReference.current;
    if (!layer) return;
    approachingReference.current = approachingBuses;
    layer.update(isWatching ? busPositions.filter((bus: BusPosition) => showAll || approachingBuses.has(bus.identifier)) : []);
    layer.setVisibility(isWatching);
  }, [busPositions, approachingBuses, showAll, isWatching, map]);

  // The route of the chosen bus. It is asked for again when the bus starts another trip and, while none was found (a
  // bus parked at the end of its line, for example), every time the bus moves.
  const routeBus: BusPosition | null = busPositions.find((bus: BusPosition) => bus.identifier === options.routeBusIdentifier) ?? null;
  const tripKey: string = routeBus?.line ? `${routeBus.identifier}|${routeBus.line}|${routeBus.variantCode}` : "";
  const [busRoute, setBusRoute] = useState<{ tripKey: string; path: LatitudeLongitude[] | null; hasFailed: boolean } | null>(null);
  const currentRoute = busRoute && busRoute.tripKey === tripKey ? busRoute : null;
  const routeRequestKey: string = !tripKey || currentRoute?.path ? "" : `${tripKey}|${routeBus?.coordinates.join()}`;
  const routeBusReference = useRef<BusPosition | null>(routeBus);
  routeBusReference.current = routeBus;
  useEffect(() => {
    const bus: BusPosition | null = routeBusReference.current;
    if (!routeRequestKey || !bus) return;
    let isCancelled: boolean = false;
    fetchTransportRoutePaths(bus.coordinates, ROUTE_REACH_METERS)
      .then((routes: TransportRoutePath[]) => {
        if (!isCancelled) setBusRoute({ tripKey, path: findPathOfBus(bus, routes), hasFailed: false });
      })
      .catch((error: unknown) => {
        recordDiagnostic(`recorrido del bus: ${String(error)}`);
        if (!isCancelled) setBusRoute({ tripKey, path: null, hasFailed: true });
      });
    return () => {
      isCancelled = true;
    };
  }, [routeRequestKey, tripKey]);

  const drawnPath: LatitudeLongitude[] | null = currentRoute?.path ?? null;
  useEffect(() => {
    if (!map || !drawnPath) return;
    const routeLine: L.Polyline = L.polyline(drawnPath, ROUTE_LINE_STYLE).addTo(map);
    return () => {
      routeLine.remove();
    };
  }, [map, drawnPath]);

  const routeProblem: string = !options.routeBusIdentifier || !routeBus || drawnPath
    ? ""
    : !routeBus.line
      ? `La Intendencia no informa qué línea hace ahora ${routeBus.busNumber}.`
      : currentRoute?.hasFailed
        ? "No se pudieron leer los recorridos de la Intendencia."
        : currentRoute
          ? `No se encontró el recorrido de ${routeBus.busNumber} (línea ${routeBus.line}) donde está ahora.`
          : "";

  // How fresh the positions are, once a minute in the dev site's log.
  useEffect(() => {
    if (!busPositions.length) return;
    const ages: number[] = busPositions.map((bus: BusPosition) => Math.round((Date.now() - bus.reportedAt) / 1000)).sort((first: number, second: number) => first - second);
    const fromCityCount: number = buses.filter((bus: CameraBusStatus) => bus.cityBus && bus.cityBus.reportedAt === bus.measuredAt).length;
    recordRepeatedDiagnostic("posiciones", `${ages.length} buses, edad mediana ${ages[Math.floor(ages.length / 2)]} s, ${fromCityCount} tomadas de la ciudad, ${buses.filter((bus: CameraBusStatus) => bus.cityBus).length} con línea`);
  }, [busPositions, buses]);

  const approachingSummary: ApproachingBusesSummary = useMemo(() => {
    if (!incidentPoint) return { message: "Elegí un siniestro, un vehículo detenido u otro reporte en el mapa.", isError: false };
    if (!currentRoutes || !hasLoaded) return { message: "Buscando buses que van hacia el punto…", isError: false };
    if (currentRoutes.hasFailed) return { message: "No se pudieron leer los recorridos de la Intendencia.", isError: true };
    if (!currentRoutes.routes.length) return { message: "Ninguna línea de transporte pasa por el punto.", isError: false };
    if (!approachingBuses.size) return { message: "Ningún bus con cámara va hacia el punto ahora.", isError: false };
    const [nearestIdentifier, nearestDistance]: [string, number] = [...approachingBuses].reduce((nearest, candidate) => (candidate[1] < nearest[1] ? candidate : nearest));
    const nearestLabel: string = buses.find((bus: CameraBusStatus) => bus.identifier === nearestIdentifier)?.label ?? "";
    return {
      message: `${approachingBuses.size === 1 ? "1 bus va" : `${approachingBuses.size} buses van`} hacia el punto. El más cercano, ${nearestLabel}, a ${formatDistance(nearestDistance)}.`,
      isError: false,
    };
  }, [incidentPoint, currentRoutes, hasLoaded, approachingBuses, buses]);

  // The same object until something changes, so the drawer is not rendered again with every update of the page.
  return useMemo(
    () => ({ sessionKey, buses, isWatching, approachingSummary, routeProblem, hasLoaded, errorMessage, signIn, signOut }),
    [sessionKey, buses, isWatching, approachingSummary, routeProblem, hasLoaded, errorMessage, signIn, signOut],
  );
}
