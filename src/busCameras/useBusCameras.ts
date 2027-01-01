// Keeps the buses with cameras up to date: which ones exist, which are connected and where they are, and draws them
// on the map: all of them, only those on their way to the selected incident (src/busCameras/approachingBuses.ts), or
// both. src/App.tsx calls this hook with the Leaflet map and passes the result to src/components/Sidebar.tsx, which
// has the options and the sign-in form, and to src/components/BusCamerasDrawer.tsx, which has the videos.
//
// The platform has its own users, separate from the map's sign-in, so nothing is asked of its server until the
// map has a session there: with a shared account or the operator's own (src/busCameras/useOttoSession.ts).

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import L from "leaflet";
import type { LatitudeLongitude } from "../../shared/types";
import { BusHeadingTracker, BusLayer, toTitleCase, type BusPosition } from "../buses/busLayer";
import { startBackgroundTimer } from "../backgroundTimer";
import { recordDiagnostic, recordRepeatedDiagnostic } from "../diagnosticLog";
import { fetchTransportRoutePaths, type TransportRoutePath } from "../transport/transportLines";
import { findApproachingBuses, findPathOfBus, hasCurrentLine, type BusApproach } from "./approachingBuses";
import { PositionEstimator, type EstimatedPosition } from "./positionEstimate";
import { rememberPath, rememberReport, restoreReports, storeReports } from "./videoTrack";
import {
  BusCameraRefusedError, canReachBusCameraServer, fetchCameraBuses, fetchCameraBusPositions, fetchConnectedIdentifiers,
  type CameraBus, type CameraBusPosition,
} from "./busCameraApi";
import { useOttoSession, type AutomaticSignInState, type OttoSession } from "./useOttoSession";

// Each bus reports about once a minute, every one at its own second, so asking often shows each report soon.
const REFRESH_MILLISECONDS: number = 5000;
// With no bus on the map, only to notice and record the ones that go to an incident (src/busCameras/useBusNotices.ts,
// src/busCameras/useIncidentRecordings.ts).
const NOTICES_REFRESH_MILLISECONDS: number = 20000;
// The city's feed comes through Apps Script, whose shared copy lasts 8 seconds.
const CITY_REFRESH_MILLISECONDS: number = 10000;
// With the page out of view, only to know the line of the buses that may be recorded.
const HIDDEN_CITY_REFRESH_MILLISECONDS: number = 60000;
// A bus this close to the incident, along its route, is "Cerca del punto": about 45 seconds at city speed, more than
// the usual age of a position.
export const NEAR_POINT_METERS: number = 300;
// From here to there a bus takes about two minutes, enough to renew its video before it matters.
export const ARRIVING_METERS: number = 800;
const ACCESS_RETRY_MILLISECONDS: number = 60000;
// What survives a reload of the tab: the chosen bus and the direction of every bus.
const CHOSEN_BUS_STORAGE_NAME: string = "cgm-bus-camera-chosen";
const HEADINGS_STORAGE_NAME: string = "cgm-bus-camera-headings";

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

// A bus on its way to the incident, as the drawer lists it.
export interface ApproachingBus {
  identifier: string;
  label: string;
  // "409 → Hospital"
  route: string;
  // "850 m"
  distance: string;
  // About to reach the incident: its camera says so until the bus passes it and leaves this list.
  isNear: boolean;
  // Whether it is a little before that, when its video gets a new connection.
  isArriving: boolean;
  coordinates: [number, number];
}

export interface BusCameras {
  // Null until there is a session, and again when the platform ends it.
  sessionKey: string | null;
  // The user of that session, and whether it is the operator's own account or a shared one.
  userName: string;
  isOwnAccount: boolean;
  automaticSignInState: AutomaticSignInState;
  // Every bus of the platform. They keep their last state while nothing is being shown.
  buses: CameraBusStatus[];
  // The connected ones as the map draws them, with their line and direction.
  busPositions: BusPosition[];
  // Whether the positions are being refreshed for the map now.
  isWatching: boolean;
  approachingSummary: ApproachingBusesSummary;
  // Whether buses are being looked for on their way to a selected incident and none is listed: the summary says why.
  hasNoApproachingBuses: boolean;
  // The buses on their way to the incident, nearest first; empty while that option is off.
  approachingBuses: ApproachingBus[];
  // The lines that pass by the incident, as "Líneas 103, 110"; "" while unknown or when none does.
  pointLines: string;
  // Why the route of the chosen bus is not drawn; "" when it is, or while it loads.
  routeProblem: string;
  hasLoaded: boolean;
  errorMessage: string;
  // With the operator's own account. Rejects with a message for the operator when the user or password is wrong or the server cannot be reached.
  signIn: (userName: string, password: string) => Promise<void>;
  // Leaves the operator's own account.
  signOut: () => void;
}

// Values kept for this tab only. With the storage blocked they simply do not survive a reload.
function readStored(storageName: string): string | null {
  try {
    return sessionStorage.getItem(storageName);
  } catch {
    return null;
  }
}

function store(storageName: string, value: string | null): void {
  try {
    if (value) sessionStorage.setItem(storageName, value);
    else sessionStorage.removeItem(storageName);
  } catch {
    // Storage blocked or full.
  }
}

// The bus chosen on the map, which src/App.tsx holds.
export function readStoredChosenBus(): string | null {
  return readStored(CHOSEN_BUS_STORAGE_NAME);
}

export function storeChosenBus(identifier: string | null): void {
  store(CHOSEN_BUS_STORAGE_NAME, identifier);
}

function createHeadingTracker(): BusHeadingTracker {
  const tracker: BusHeadingTracker = new BusHeadingTracker();
  try {
    tracker.restore(readStored(HEADINGS_STORAGE_NAME) ?? "[]");
  } catch {
    // Unreadable text: the directions are worked out again.
  }
  return tracker;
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
  const { company, fleetNumber } = splitBusLabel(bus.label);
  const cityBus: BusPosition | undefined = cityBusesByKey.get(cityBusKey(company, fleetNumber));
  if (cityBus && hasCurrentLine(cityBus)) bus = { ...bus, cityBus };
  // A time in the future is a wrong clock, not a newer position.
  if (!cityBus || cityBus.reportedAt <= bus.measuredAt || cityBus.reportedAt > Date.now() + 60000) return bus;
  return { ...bus, coordinates: cityBus.coordinates, measuredAt: cityBus.reportedAt, speed: cityBus.speed, heading: cityBus.heading };
}

// "850 m" or "2,4 km".
export function formatDistance(meters: number): string {
  return meters < 1000 ? `${Math.max(10, Math.round(meters / 10) * 10)} m` : `${(meters / 1000).toFixed(1).replace(".", ",")} km`;
}

// "409 → Hospital"
export function describeRoute(bus: BusPosition): string {
  return `${bus.line}${bus.destination ? ` → ${toTitleCase(bus.destination)}` : ""}`;
}

// Tells the trips of a bus apart; "" while its line is unknown.
function tripKeyOf(bus: BusPosition): string {
  return bus.line ? `${bus.identifier}|${bus.line}|${bus.variantCode}` : "";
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
  // Whether to sign in with a shared account when the operator is not using their own.
  usesSharedAccounts: boolean;
  // The two independent options of the layer: every connected bus, and the ones on their way to `incidentPoint`.
  showAll: boolean;
  showApproaching: boolean;
  // Where the selected incident, controller or traffic light is, or null when none is selected. Must be the same object until it moves.
  incidentPoint: LatitudeLongitude | null;
  // The bus the operator chose, marked on the map; null for none.
  chosenBusIdentifier: string | null;
  // The buses with an open camera. They stay on the map, marked and with their route, until the camera is closed. Must
  // be the same array until it changes.
  openCameraIdentifiers: string[];
  // Whether to keep the positions up to date, less often, with nothing to draw.
  watchesForNotices: boolean;
  // Whether that must also work with the page out of view, to record the incidents.
  worksOutOfView: boolean;
  // The buses of the city's feed (src/buses/useBusSession.ts) under their cityBusKey, and how to ask for new ones.
  cityBusesByKey: Map<string, BusPosition>;
  refreshCityBuses: () => void;
  // Receives the bus clicked on the map.
  onOpenBus: (bus: CameraBus) => void;
}

// The dotted route of each bus with an open camera, in the colour of the camera buses.
const ROUTE_LINE_STYLE: L.PolylineOptions = { color: "#7c3aed", weight: 5, opacity: 0.85, dashArray: "0 10", lineCap: "round", interactive: false };
// The dotted line from each bus on its way to the incident, in the orange of those buses.
const APPROACH_LINE_STYLE: L.PolylineOptions = { ...ROUTE_LINE_STYLE, color: "#ea580c" };
// How far from the bus its route may pass: the position of a bus is less exact than the drawing.
const ROUTE_REACH_METERS: number = 40;

const NO_APPROACHING_BUSES: Map<string, BusApproach> = new Map();

// The last route found for a bus.
interface BusRoute {
  // The trip it was looked for, so another trip asks again.
  tripKey: string;
  // The route of that trip, or of the one before while the new one is not found; null when none was ever found.
  path: LatitudeLongitude[] | null;
  isOfThisTrip: boolean;
  hasFailed: boolean;
}

export function useBusCameras(map: L.Map | null, options: BusCamerasOptions): BusCameras {
  const { isOn, usesSharedAccounts, showAll, incidentPoint, cityBusesByKey, refreshCityBuses, onOpenBus } = options;
  const session: OttoSession = useOttoSession(isOn, usesSharedAccounts);
  const { sessionKey, isOwnAccount, signInWithOwnAccount, reportEnded } = session;
  const [platformBuses, setPlatformBuses] = useState<CameraBusStatus[]>([]);
  const [hasLoaded, setHasLoaded] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [headingTracker] = useState<BusHeadingTracker>(createHeadingTracker);
  useEffect(() => {
    const keepHeadings = (): void => store(HEADINGS_STORAGE_NAME, headingTracker.toText());
    window.addEventListener("pagehide", keepHeadings);
    return () => window.removeEventListener("pagehide", keepHeadings);
  }, [headingTracker]);
  const layerReference = useRef<BusLayer | null>(null);
  // The layer lives as long as the map, so it calls whatever handler is current.
  const onOpenBusReference = useRef<(bus: CameraBus) => void>(onOpenBus);
  onOpenBusReference.current = onOpenBus;
  const platformBusesReference = useRef<CameraBusStatus[]>([]);
  platformBusesReference.current = platformBuses;

  // The buses on their way to the incident, for the layer's colour.
  const approachingReference = useRef<Map<string, BusApproach>>(NO_APPROACHING_BUSES);

  const markedBusesReference = useRef<Set<string>>(new Set());

  // One layer per map instance; it is dropped when the map is recreated.
  useEffect(() => {
    if (!map) return;
    const layer: BusLayer = new BusLayer(map, { markerClassName: "has-camera",
      isHighlighted: (bus: BusPosition) => approachingReference.current.has(bus.identifier),
      isChosen: (bus: BusPosition) => markedBusesReference.current.has(bus.identifier),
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

  // Each session starts from nothing. Why the last one ended stays on screen until there is another.
  useEffect(() => {
    setPlatformBuses([]);
    setHasLoaded(false);
    if (sessionKey) setErrorMessage("");
  }, [sessionKey]);

  const signIn = useCallback(async (userName: string, password: string): Promise<void> => {
    try {
      await signInWithOwnAccount(userName, password);
    } catch (error) {
      if (error instanceof BusCameraRefusedError) throw new Error(`Usuario o contraseña incorrectos, o sin permiso para este servicio (código ${error.code})`);
      throw error;
    }
  }, [signInWithOwnAccount]);

  const { leaveOwnAccount } = session;
  const signOut = useCallback((): void => {
    setErrorMessage("");
    leaveOwnAccount();
  }, [leaveOwnAccount]);

  // Reads the list once per session and the connected buses and their positions every REFRESH_MILLISECONDS, also while
  // the tab is hidden (less often), so the buses are up to date when the operator comes back.
  // Each round waits for the one before, so a slow server never gets piled-up requests.
  const approachPoint: LatitudeLongitude | null = isOn && options.showApproaching ? incidentPoint : null;
  const { openCameraIdentifiers } = options;
  // The buses with an open camera are followed also with no incident selected.
  const isWatching: boolean = Boolean(sessionKey) && isOn && (showAll || approachPoint !== null || openCameraIdentifiers.length > 0);
  const isKeptUpToDate: boolean = isWatching || (isOn && options.watchesForNotices);
  useEffect(() => {
    if (!sessionKey || !isKeptUpToDate) return;
    let isCancelled: boolean = false;
    let cancelTimer: () => void = () => undefined;
    let knownBuses: CameraBus[] | null = null;

    let isRefreshing: boolean = false;
    const refresh = async (): Promise<void> => {
      isRefreshing = true;
      try {
        knownBuses = knownBuses ?? (await fetchCameraBuses(sessionKey));
        const connectedIdentifiers: Set<string> = new Set(await fetchConnectedIdentifiers(sessionKey));
        const connectedBuses: CameraBus[] = knownBuses.filter((bus: CameraBus) => connectedIdentifiers.has(bus.identifier));
        const positions: CameraBusPosition[] = await fetchCameraBusPositions(sessionKey, connectedBuses.map((bus: CameraBus) => bus.identifier));
        if (isCancelled) return;
        const positionsByIdentifier: Map<string, CameraBusPosition> = new Map(positions.map((position: CameraBusPosition) => [position.identifier, position]));
        // A bus without signal keeps its last position.
        const previousBuses: Map<string, CameraBusStatus> = new Map(platformBusesReference.current.map((bus: CameraBusStatus) => [bus.identifier, bus]));
        setPlatformBuses(
          knownBuses.map((bus: CameraBus) => ({
            coordinates: null, measuredAt: 0, heading: null, speed: null, cityBus: null,
            ...previousBuses.get(bus.identifier),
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
          // The key stopped working. A shared account is replaced by itself; the operator is told about their own only when
          // no shared one takes over.
          if (isOwnAccount && !usesSharedAccounts) setErrorMessage(`La sesión de cámaras se cerró (código ${error.code}). Ingresá de nuevo.`);
          reportEnded(sessionKey);
          return;
        }
        setErrorMessage(error instanceof Error ? error.message : String(error));
      }
      isRefreshing = false;
      if (!isCancelled) cancelTimer = startBackgroundTimer(() => void refresh(), isWatching && !document.hidden ? REFRESH_MILLISECONDS : NOTICES_REFRESH_MILLISECONDS);
    };

    // Back in the tab: now, without waiting for the timer.
    const refreshOnReturn = (): void => {
      if (document.hidden || isRefreshing) return;
      cancelTimer();
      void refresh();
    };
    void refresh();
    document.addEventListener("visibilitychange", refreshOnReturn);
    return () => {
      isCancelled = true;
      cancelTimer();
      document.removeEventListener("visibilitychange", refreshOnReturn);
    };
  }, [sessionKey, isOwnAccount, usesSharedAccounts, isWatching, isKeptUpToDate, reportEnded]);

  const buses: CameraBusStatus[] = useMemo(() => platformBuses.map((bus: CameraBusStatus) => withNewestPosition(bus, cityBusesByKey)), [platformBuses, cityBusesByKey]);

  // While the buses are watched, the city's feed is asked for as often as it brings something new: it gives the line
  // of each bus and positions between two reports of the platform.
  useEffect(() => {
    if (!isWatching) return;
    // Not while the tab is hidden: every request spends the quota that all the operators share.
    const refresh = (): void => {
      if (!document.hidden) refreshCityBuses();
    };
    refresh();
    const timer: number = window.setInterval(refresh, CITY_REFRESH_MILLISECONDS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [isWatching, refreshCityBuses]);

  // Out of view the page stops asking for the city's feed (src/buses/useBusSession.ts). The recording of incidents needs
  // it, because it says which line each bus runs, and asks for it once a minute.
  const { worksOutOfView } = options;
  useEffect(() => {
    if (!worksOutOfView) return;
    let cancelTimer: () => void = () => undefined;
    const refresh = (): void => {
      if (document.hidden) refreshCityBuses();
      cancelTimer = startBackgroundTimer(refresh, HIDDEN_CITY_REFRESH_MILLISECONDS);
    };
    refresh();
    return () => cancelTimer();
  }, [worksOutOfView, refreshCityBuses]);

  // Every report is remembered, to know where a bus was when its video was recorded (src/busCameras/videoTrack.ts).
  useEffect(() => {
    buses.forEach(({ identifier, coordinates, measuredAt, speed, heading }: CameraBusStatus) => {
      if (coordinates && measuredAt) rememberReport(identifier, { at: measuredAt, coordinates, heading: speed ? heading : null });
    });
  }, [buses]);
  const openCamerasReference = useRef<string[]>(openCameraIdentifiers);
  openCamerasReference.current = openCameraIdentifiers;
  useEffect(() => {
    restoreReports();
    const keepReports = (): void => storeReports(openCamerasReference.current);
    window.addEventListener("pagehide", keepReports);
    return () => window.removeEventListener("pagehide", keepReports);
  }, []);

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

  // The routes of the buses with an open camera, by bus, asked for below.
  const [busRoutes, setBusRoutes] = useState<Map<string, BusRoute>>(new Map());
  useEffect(() => {
    busRoutes.forEach(({ path }: BusRoute, identifier: string) => {
      if (path) rememberPath(identifier, path);
    });
  }, [busRoutes]);
  const [positionEstimator] = useState<PositionEstimator>(() => new PositionEstimator());

  // The connected buses in the shape the map draws, with their direction. The ones with an open camera stay,
  // even if they lose their signal for a while.
  const busPositions: BusPosition[] = useMemo(() => {
    const positions: BusPosition[] = buses.flatMap((bus: CameraBusStatus) => ((bus.isConnected || openCameraIdentifiers.includes(bus.identifier)) && bus.coordinates ? [toBusPosition(bus, bus.coordinates)] : []));
    // The direction worked out from the movement is the fallback: a moving bus reports its own.
    headingTracker.apply(positions);
    const busesByIdentifier: Map<string, CameraBusStatus> = new Map(buses.map((bus: CameraBusStatus) => [bus.identifier, bus]));
    positions.forEach((position: BusPosition) => {
      const bus: CameraBusStatus | undefined = busesByIdentifier.get(position.identifier);
      if (!bus?.speed || bus.heading === null) return;
      position.heading = bus.heading;
      headingTracker.remember(bus.identifier, bus.heading);
    });
    // The buses whose route is known are drawn where they should be by the next refresh, and get there by then.
    positions.forEach((position: BusPosition) => {
      const busRoute: BusRoute | undefined = busRoutes.get(position.identifier);
      const path: LatitudeLongitude[] | null = busRoute?.path && busRoute.isOfThisTrip && busRoute.tripKey === tripKeyOf(position)
        ? busRoute.path
        : (pointRoutes?.routes.find((route: TransportRoutePath) => route.variantCode !== "" && route.variantCode === position.variantCode && route.lineName === position.line && route.path.length > 1)?.path ?? null);
      const estimate: EstimatedPosition | null = path && positionEstimator.estimate(position, path, Date.now() + REFRESH_MILLISECONDS);
      if (estimate) Object.assign(position, estimate, { glideMilliseconds: REFRESH_MILLISECONDS });
    });
    return positions;
  }, [buses, openCameraIdentifiers, headingTracker, positionEstimator, pointRoutes, busRoutes]);

  // An answer for an incident selected before is not used for the new one.
  const currentRoutes = pointRoutes && pointRoutes.point === routesPoint ? pointRoutes : null;
  const approachingBuses: Map<string, BusApproach> = useMemo(
    () => (currentRoutes?.routes.length ? findApproachingBuses(busPositions.filter((bus: BusPosition) => bus.line), [...cityBusesByKey.values()], currentRoutes.routes, currentRoutes.point) : NO_APPROACHING_BUSES),
    [busPositions, cityBusesByKey, currentRoutes],
  );

  // Every bus with an open camera is marked. The chosen one without a camera, only while it goes to the incident.
  const { chosenBusIdentifier } = options;
  const markedBuses: Set<string> = useMemo(
    () => new Set([...openCameraIdentifiers, ...(chosenBusIdentifier && approachingBuses.has(chosenBusIdentifier) ? [chosenBusIdentifier] : [])]),
    [openCameraIdentifiers, chosenBusIdentifier, approachingBuses],
  );

  // Draws the buses the options ask for whenever anything changes; an empty list (signed out) clears the map.
  useEffect(() => {
    const layer: BusLayer | null = layerReference.current;
    if (!layer) return;
    approachingReference.current = approachingBuses;
    markedBusesReference.current = markedBuses;
    // A bus with an open camera stays on the map after it passes the incident.
    layer.update(isWatching ? busPositions.filter((bus: BusPosition) => showAll || approachingBuses.has(bus.identifier) || markedBuses.has(bus.identifier)) : []);
    layer.setVisibility(isWatching);
  }, [busPositions, approachingBuses, markedBuses, showAll, isWatching, map]);

  // What each of those buses still has to travel, as dotted lines that end at the incident.
  useEffect(() => {
    if (!map || !approachingBuses.size) return;
    const lines: L.Polyline[] = [...approachingBuses.values()].filter((approach: BusApproach) => approach.pathFromPoint.length > 1).map((approach: BusApproach) => L.polyline(approach.pathFromPoint, APPROACH_LINE_STYLE));
    const lineGroup: L.LayerGroup = L.layerGroup(lines).addTo(map);
    return () => {
      lineGroup.remove();
    };
  }, [map, approachingBuses]);

  const approachingList: ApproachingBus[] = useMemo(
    () =>
      busPositions
        .flatMap((bus: BusPosition) => {
          const approach: BusApproach | undefined = approachingBuses.get(bus.identifier);
          return approach ? [{ bus, distanceLeft: approach.distanceLeft }] : [];
        })
        .sort((first, second) => first.distanceLeft - second.distanceLeft)
        .map(({ bus, distanceLeft }) => ({
          identifier: bus.identifier,
          label: String(bus.busNumber),
          route: describeRoute(bus),
          distance: formatDistance(distanceLeft),
          isNear: distanceLeft <= NEAR_POINT_METERS,
          isArriving: distanceLeft > NEAR_POINT_METERS && distanceLeft <= ARRIVING_METERS,
          coordinates: bus.coordinates,
        })),
    [busPositions, approachingBuses],
  );

  // The route of each bus with an open camera. It is asked for again when the bus starts another trip and, while none was
  // found (a bus parked at the end of its line, for example), every time the bus moves.
  const askedRoutesReference = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const askedRoutes: Map<string, string> = askedRoutesReference.current;
    [...askedRoutes.keys()].filter((identifier: string) => !openCameraIdentifiers.includes(identifier)).forEach((identifier: string) => askedRoutes.delete(identifier));
    busPositions.filter((bus: BusPosition) => openCameraIdentifiers.includes(bus.identifier)).forEach((bus: BusPosition) => {
      const tripKey: string = tripKeyOf(bus);
      const known: BusRoute | undefined = busRoutes.get(bus.identifier);
      if (!tripKey || (known?.tripKey === tripKey && known.isOfThisTrip)) return;
      const requestKey: string = `${tripKey}|${bus.coordinates.join()}`;
      if (askedRoutes.get(bus.identifier) === requestKey) return;
      askedRoutes.set(bus.identifier, requestKey);
      const keep = (path: LatitudeLongitude[] | null, hasFailed: boolean): void => {
        // A newer request is on its way, or the camera was closed.
        if (askedRoutes.get(bus.identifier) !== requestKey) return;
        // The line on the map stays until there is a better one.
        setBusRoutes((previous: Map<string, BusRoute>) => new Map(previous).set(bus.identifier, { tripKey, path: path ?? previous.get(bus.identifier)?.path ?? null, isOfThisTrip: path !== null, hasFailed }));
      };
      fetchTransportRoutePaths(bus.coordinates, ROUTE_REACH_METERS)
        .then((routes: TransportRoutePath[]) => keep(findPathOfBus(bus, routes), false))
        .catch((error: unknown) => {
          recordDiagnostic(`recorrido del bus: ${String(error)}`);
          keep(null, true);
        });
    });
  }, [busPositions, openCameraIdentifiers, busRoutes]);

  useEffect(() => {
    if (!map) return;
    const paths: LatitudeLongitude[][] = openCameraIdentifiers.flatMap((identifier: string) => {
      const path: LatitudeLongitude[] | null = busRoutes.get(identifier)?.path ?? null;
      return path ? [path] : [];
    });
    // Two buses of the same line share the drawing.
    const uniquePaths: Map<string, LatitudeLongitude[]> = new Map(paths.map((path: LatitudeLongitude[]) => [`${path.length}|${path[0]}|${path[path.length - 1]}`, path]));
    const lineGroup: L.LayerGroup = L.layerGroup([...uniquePaths.values()].map((path: LatitudeLongitude[]) => L.polyline(path, ROUTE_LINE_STYLE))).addTo(map);
    return () => {
      lineGroup.remove();
    };
  }, [map, openCameraIdentifiers, busRoutes]);

  // Said about the first open camera without a line, and only while the drawing is asked for.
  const routeProblem: string = useMemo(() => {
    for (const bus of busPositions) {
      const route: BusRoute | undefined = busRoutes.get(bus.identifier);
      if (!openCameraIdentifiers.includes(bus.identifier) || route?.path) continue;
      if (!bus.line) return `La Intendencia no informa qué línea hace ahora ${bus.busNumber}.`;
      if (route?.hasFailed) return "No se pudieron leer los recorridos de la Intendencia.";
      if (route) return `No se encontró el recorrido de ${bus.busNumber} (línea ${bus.line}) donde está ahora.`;
    }
    return "";
  }, [busPositions, busRoutes, openCameraIdentifiers]);

  // How fresh the positions are, once a minute in the dev site's log.
  useEffect(() => {
    if (!busPositions.length) return;
    const ages: number[] = busPositions.map((bus: BusPosition) => Math.round((Date.now() - bus.reportedAt) / 1000)).sort((first: number, second: number) => first - second);
    const fromCityCount: number = buses.filter((bus: CameraBusStatus) => bus.cityBus && bus.cityBus.reportedAt === bus.measuredAt).length;
    recordRepeatedDiagnostic("posiciones", `${ages.length} buses, edad mediana ${ages[Math.floor(ages.length / 2)]} s, ${fromCityCount} tomadas de la ciudad, ${buses.filter((bus: CameraBusStatus) => bus.cityBus).length} con línea`);
  }, [busPositions, buses]);

  const pointLines: string = useMemo(() => {
    const lineNames: string[] = [...new Set((currentRoutes?.routes ?? []).map((route: TransportRoutePath) => route.lineName).filter(Boolean))]
      .sort((first: string, second: string) => first.localeCompare(second, "es", { numeric: true }));
    return lineNames.length ? `${lineNames.length === 1 ? "Línea" : "Líneas"} ${lineNames.join(", ")}` : "";
  }, [currentRoutes]);

  const approachingSummary: ApproachingBusesSummary = useMemo(() => {
    if (!incidentPoint) return { message: "Elegí un incidente, un controlador o un semáforo en el mapa.", isError: false };
    if (!currentRoutes || !hasLoaded) return { message: "Buscando buses que van hacia el punto…", isError: false };
    if (currentRoutes.hasFailed) return { message: "No se pudieron leer los recorridos de la Intendencia.", isError: true };
    if (!currentRoutes.routes.length) return { message: "Ninguna línea de transporte pasa por el punto.", isError: false };
    const [nearestBus]: ApproachingBus[] = approachingList;
    if (!nearestBus) return { message: "Ningún bus con cámara va hacia el punto ahora.", isError: false };
    return {
      message: `${approachingList.length === 1 ? "1 bus va" : `${approachingList.length} buses van`} hacia el punto. El más cercano, ${nearestBus.label}, a ${nearestBus.distance}.`,
      isError: false,
    };
  }, [incidentPoint, currentRoutes, hasLoaded, approachingList]);

  const hasNoApproachingBuses: boolean = routesPoint !== null && !approachingList.length;

  // "Ubicar" goes to where the map draws the bus.
  const shownBuses: CameraBusStatus[] = useMemo(() => {
    const coordinatesByIdentifier: Map<string, [number, number]> = new Map(busPositions.map((bus: BusPosition) => [bus.identifier, bus.coordinates]));
    return buses.map((bus: CameraBusStatus) => ({ ...bus, coordinates: coordinatesByIdentifier.get(bus.identifier) ?? bus.coordinates }));
  }, [buses, busPositions]);

  const { userName, automaticState: automaticSignInState } = session;
  // The same object until something changes, so the drawer is not rendered again with every update of the page.
  return useMemo(
    () => ({ sessionKey, userName, isOwnAccount, automaticSignInState, buses: shownBuses, busPositions, isWatching, approachingSummary, hasNoApproachingBuses, approachingBuses: approachingList, pointLines, routeProblem, hasLoaded, errorMessage, signIn, signOut }),
    [sessionKey, userName, isOwnAccount, automaticSignInState, shownBuses, busPositions, isWatching, approachingSummary, hasNoApproachingBuses, approachingList, pointLines, routeProblem, hasLoaded, errorMessage, signIn, signOut],
  );
}
