// Root component. It wires together:
//   - useSharedState: Waze feed, shared tracked events with reviews and online users, polled from Apps Script,
//   - loadCameras: the My Maps camera layer, loaded once on open,
//   - useBusSession: the 40-second live-bus sessions,
//   - useViaPublica: the Intendencia's street works and closures, while that layer is on,
// and renders the map (MapView), the left Sidebar, one right drawer at a time (alerts, travel times,
// communication report or plan check), the "vía pública" drawer, toasts and the name dialog. All cross-panel state (what is selected, which drawer is
// open) lives here.

import { findCameraLink } from "./map/cameraLink";
import { isFestiveSeasonOpen } from "./festive/festiveSeason";
import { playFestiveBurst, startFestiveClickSparkles } from "./festive/festiveEffects";
import { useAppUpdate, type AppUpdate } from "./hooks/useAppUpdate";
import { isPoliceNearby } from "./social/policeNearby";
import { knownLocation, lookUpLocation } from "./geocoding/streetLookup";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type L from "leaflet";

import type { ControllerMarkState, LatitudeLongitude, PriorityEventKind, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../shared/types";
import { MAXIMUM_OPEN_BUS_CAMERAS, persistMapView, usePersistentSettings } from "./settings";
import { useSharedState } from "./hooks/useSharedState";
import { useBusSession } from "./buses/useBusSession";
import type { BusPosition } from "./buses/busLayer";
import { loadCameras, type CameraFeature } from "./map/parseKml";
import { readCached, writeCached } from "./browserCache";
import { canReachTransportServer, fetchTransportRoutes, type TransportHit } from "./transport/transportLines";
import { MapView, type FocusRequest, type MapSelection } from "./map/MapView";
import { isWorkInForce } from "./viaPublica/workSchedule";
import { useServiceDirectory } from "./controllers/serviceNumbers";
import { AlertPopup, CameraPopup, ControllerPopup, LinePopup, OwnPointPopup, PlacePopup, SensorPopup, TrafficLightPopup, TransportPopup, WorkPopup, type NearbyCamera, type NearbyWork } from "./components/FeaturePopup";
import type { ResolvedPlace } from "./geocoding/ideUruguay";
import { distanceMeters } from "./map/geometry";
import { Sidebar, type LoadStatus } from "./components/Sidebar";
import { friendlyLoadError } from "./api";
import { TopBar } from "./components/TopBar";
import { AlertsDrawer } from "./components/AlertsDrawer";
import { BUS_NOTICE_COLOR, BusNoticeBadges } from "./components/BusNoticeBadges";
import { MarqueeText } from "./components/MarqueeText";
import { OmniaDrawer } from "./components/OmniaDrawer";
import { ApproachingBusList } from "./components/ApproachingBusList";
import { IncidentRecordings } from "./components/IncidentRecordings";
import { BusCamerasDrawer } from "./components/BusCamerasDrawer";
import type { CameraBus } from "./busCameras/busCameraApi";
import { deleteOldRecordings } from "./busCameras/recordingStore";
import { ARRIVING_METERS, cityBusKey, NEAR_POINT_METERS, readStoredChosenBus, storeChosenBus, useBusCameraAccess, useBusCameras } from "./busCameras/useBusCameras";
import { recordDiagnostic } from "./diagnosticLog";
import { controllerIdentifierOf, isDownController, listUnmarkedDownControllers } from "./busCameras/downControllers";
import { isOwnPoint } from "./busCameras/ownPointIdentifier";
import { useOwnPoints, type OwnPoint, type OwnPoints } from "./busCameras/ownPoints";
import { useBusNotices, type BusNotice } from "./busCameras/useBusNotices";
import { useVideoNotices, type VideoNotice } from "./busCameras/useVideoNotices";
import { useIncidentApproaches, type ApproachingCameraBus, type IncidentApproaches } from "./busCameras/useIncidentApproaches";
import { useIncidentRecordings, type IncidentRecordings as IncidentRecordingsData } from "./busCameras/useIncidentRecordings";
import { TravelTimesDrawer } from "./components/TravelTimesDrawer";
import { CommunicationDrawer } from "./components/CommunicationDrawer";
import { PlanCheckDrawer } from "./components/PlanCheckDrawer";
import { ViaPublicaDrawer } from "./components/ViaPublicaDrawer";
import { useViaPublica } from "./viaPublica/useViaPublica";
import type { ViaPublicaWork } from "./viaPublica/viaPublica";
import { NameDialog, type OperatorName } from "./components/NameDialog";
import { NameVotePanel } from "./components/NameVotePanel";
import { KeepTrafficUpdatedDialog } from "./components/KeepTrafficUpdatedDialog";
import { OttoUpdateDialog } from "./components/OttoUpdateDialog";
import { VersionChangesDialog } from "./components/VersionChangesDialog";
import { SwitchSpotlight } from "./components/SwitchSpotlight";
import { Icon } from "./icons";
import { copyPlainText, describeEvent, firstNameOf, formatClockTime, formatTimeAgo } from "./format";
import { createCameraProximity, createWazeAreaFilter, type WazeAreaFilter } from "./waze/wazeArea";
import { isAlertKindShown, isLineKindShown, wazeAlertKind } from "./waze/wazeKinds";
import { findTrafficLightSources, isWazeTrafficLightFault, wazeFaultMarkKey, SAME_INCIDENT_METERS, type TrafficLightSources } from "./trafficLights/incidentSources";
import { eventRowKey } from "./dayReport/reportContent";
import { groupEvents, incidentIdentifiersOf, memberIdentifiersOf, mergeTrafficLightFaults, selectEndedIncidents, selectNewIncidents, type GroupedEvents } from "./waze/eventGroups";
import { identifiersToChangeKind, incidentKindLabel, withAlertKind } from "./waze/incidentKind";
import { describeSlowTraffic, findSlowTraffic, SLOW_TRAFFIC_CAMERA_RADIUS_METERS, useSlowTrafficNotices, type SlowTraffic, type SlowTrafficNotice } from "./waze/useSlowTrafficNotices";
import { useBusStreetNotices } from "./waze/useBusStreetNotices";
import { useSensorStatus, type AcyclicaSensor, type SensorChange } from "./sensors/useSensorStatus";
import { useUteOutages, type UteZone, type UteZoneChange } from "./ute/useUteOutages";
import type { SearchServiceItem } from "./components/GlobalSearch";
import { scheduleControllerWebChecks } from "./controllers/controllerWebStatus";
import { useControllerDayLog, useDayReport, type ReportEditing } from "./dayReport/useDayReport";
import { useOutdatedControllerMarks } from "./controllers/useOutdatedControllerMarks";
import { NORMAL_CONTROLLER_STATUS, useControllerStatus, type ControllerChange, type OmniaController } from "./controllers/useControllerStatus";
import { controllerStatusColor, controllerStatusTextColor } from "./map/mapLayers";
import { recentKeys, useClearedRecents } from "./hooks/useClearedRecents";
import { trafficLightGroupIdentifier, useTrafficLightReports, type TrafficLightGroup, type TrafficLightReport } from "./trafficLights/useTrafficLightReports";
import type { TrafficLightMarkState } from "./trafficLights/resolution";
import { TRAFFIC_LIGHT_COLORS } from "./map/mapLayers";
import { MINIMUM_CONNECTOR_VERSION, connectorSource, connectorState, isConnectorInstalled } from "./connector/extensionConnector";
import type { WazeSnapshot } from "../shared/types";

// A toast is either a new event (clickable, opens it) or a short confirmation message.
interface Toast {
  toastIdentifier: number;
  text: string;
  // Second line, like the meta line of a drawer row ("Reportado 05:06 p. m. · ahora"). No tags.
  detail?: string;
  iconName: string;
  color: string;
  eventIdentifier: string | null;
  // Where clicking the toast moves the map (a sensor), when it is not an event.
  coordinates?: LatitudeLongitude;
  // Stays on screen until its "Descartar" button is clicked (Omnia controllers out of "On"). Clicking the toast
  // itself still frames the place without closing it.
  isPersistent?: boolean;
  // Groups the persistent toasts of one thing ("controller:14003"), so it can be removed when that thing recovers.
  topicKey?: string;
  // The camera bus it is about: a click opens its camera too.
  busNotice?: BusNotice;
  // The video of a "No ubicable" incident it is about: a click opens the incident with its recordings.
  videoNotice?: VideoNotice;
  // The slow traffic it is about: a click opens its line or report.
  slowTrafficNotice?: SlowTrafficNotice;
  // Feedback of the operator's own action (notify): shown even during the startup calm.
  isFeedback?: boolean;
  // Set when the toast is closing: it slides out to the right (CSS "is-tucked") and is removed once that ends.
  isLeaving?: boolean;
}

// How long a closing toast takes to slide out to the right (matches the toast-tuck animation in theme.css).
const TOAST_EXIT_MILLISECONDS: number = 400;

// Startup calm: when the app opens, every source reports what is already going on (open accidents, controllers
// out of On, pending traffic-light reports), which used to fill the screen with toasts, beeps and browser notices.
// Until the startup ends those are held back and counted; then one summary toast says how many there were (they
// are all in the drawer's "Recientes" and the source lists). The startup ends 20 seconds after the first Waze
// data arrives (the heaviest load), and never later than 90 seconds after opening. Feedback toasts of the
// operator's own clicks ("Copiado…") always show.
const STARTUP_SETTLE_MILLISECONDS: number = 20000;
const STARTUP_LONGEST_MILLISECONDS: number = 90000;
let startupEndsAt: number = Date.now() + STARTUP_LONGEST_MILLISECONDS;
let heldStartupAlertCount: number = 0;
const isStartingUp = (): boolean => Date.now() < startupEndsAt;

// A short beep for new events when the user enabled sound (never during the startup calm).
function playBeep(): void {
  if (isStartingUp()) return;
  try {
    const audioContext: AudioContext = new AudioContext();
    const oscillator: OscillatorNode = audioContext.createOscillator();
    const gain: GainNode = audioContext.createGain();
    oscillator.frequency.value = 880;
    gain.gain.value = 0.08;
    oscillator.connect(gain);
    gain.connect(audioContext.destination);
    oscillator.start();
    oscillator.stop(audioContext.currentTime + 0.18);
  } catch {
    // Audio blocked until the user interacts with the page: skip.
  }
}

// The drawers that open on the right. Only one is open at a time, so they never cover each other.
type RightPanel = "alerts" | "travelTimes" | "planCheck";

// How often what is older than an hour is deleted from the recordings of the bus cameras.
const RECORDINGS_CLEANUP_MILLISECONDS: number = 5 * 60000;

// The selections "Mostrar los que van al punto elegido" works for.
const BUS_DESTINATION_KINDS: Set<MapSelection["kind"]> = new Set(["alert", "event", "controller", "trafficLight", "ownPoint"]);
// Width the bus cameras drawer gets, at least, when the operator asks for two cameras per row.
const TWO_CAMERAS_DRAWER_WIDTH: number = 640;

const isNarrowScreen = (): boolean => window.matchMedia("(max-width: 760px)").matches;

// With the bus cameras open, the left panel closes when the map would be narrower than this.
const MINIMUM_MAP_WIDTH: number = 250;
// With the report open, what is left of the map before a drawer of a fixed width has to close.
const MINIMUM_MAP_STRIP: number = 90;

const NO_CONTROLLERS: OmniaController[] = [];
// The report gets the same empty list each time while there is no Waze data.
const NO_LINES: WazeLineFeature[] = [];

export function App(): ReactElement {
  const [settings, updateSettings] = usePersistentSettings();
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(!isNarrowScreen());
  const [rightPanel, setRightPanel] = useState<RightPanel | null>(null);
  const isAlertsDrawerOpen: boolean = rightPanel === "alerts";
  const isTravelTimesOpen: boolean = rightPanel === "travelTimes";
  // "Reporte de comunicación" can be resized, so like the bus cameras it is its own drawer: to their right, and to the
  // left of the ones with a fixed width, which can be open beside it.
  const [isCommunicationOpen, setIsCommunicationOpen] = useState<boolean>(false);
  const isPlanCheckOpen: boolean = rightPanel === "planCheck";
  // The bus cameras are their own drawer too, so the notifications open beside them without stopping the videos.
  // This says whether the operator has it open; `isBusCamerasOpen` below, whether it also has something to show.
  const [isBusCamerasAllowed, setIsBusCamerasOpen] = useState<boolean>(false);
  // "Vía pública" is its own drawer, independent of the right panel (like Omnia): it opens beside whatever is open.
  const [isViaPublicaOpen, setIsViaPublicaOpen] = useState<boolean>(false);
  // Opens a drawer, or closes it when it is already the open one.
  const toggleRightPanel = useCallback((panel: RightPanel): void => {
    setRightPanel((previous: RightPanel | null) => (previous === panel ? null : panel));
    // The two wide tables do not fit beside the report.
    if (panel !== "alerts") setIsCommunicationOpen(false);
  }, []);
  const toggleCommunication = useCallback((): void => {
    setIsCommunicationOpen((previous: boolean) => !previous);
    setRightPanel((previous: RightPanel | null) => (previous === "alerts" ? previous : null));
  }, []);
  // The Omnia drawer is separate from the right drawers above, so it can be open together with any of them
  // (notifications, travel times…); it sits to the left of that one. The top bar's Omnia button toggles it.
  const [isOmniaDrawerOpen, setIsOmniaDrawerOpen] = useState<boolean>(false);
  const closeRightPanel = useCallback((panel: RightPanel): void => {
    setRightPanel((previous: RightPanel | null) => (previous === panel ? null : previous));
  }, []);
  // Asked until both first and last name are known (browsers from before the last name was asked see it once).
  const [isNameDialogOpen, setIsNameDialogOpen] = useState<boolean>(!settings.firstName || !settings.lastName);
  // The changes of each version, opened from the button beside the version in the top bar.
  const [isVersionChangesOpen, setIsVersionChangesOpen] = useState<boolean>(false);
  const closeVersionChanges = useCallback((): void => setIsVersionChangesOpen(false), []);
  const [map, setMap] = useState<L.Map | null>(null);
  const [selection, setSelection] = useState<MapSelection | null>(null);
  // Whether the IM's GeoServer answers from this browser (only inside the IM network); the switch is hidden if not.
  // Null until it is known.
  const [canReachTransportLines, setCanReachTransportLines] = useState<boolean | null>(null);
  const canUseTransportLines: boolean = canReachTransportLines === true;
  useEffect(() => {
    let isCancelled: boolean = false;
    void canReachTransportServer().then((isReachable: boolean) => {
      if (!isCancelled) setCanReachTransportLines(isReachable);
    });
    return () => {
      isCancelled = true;
    };
  }, []);
  // Routes found by the last click on the "Líneas de transporte" layer (selection kind "transport").
  const [transportHit, setTransportHit] = useState<TransportHit | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  // The camera list of the last visit (up to 7 days old) is shown at once; the fresh list replaces it when it arrives.
  const [savedCameras] = useState(() => readCached<CameraFeature[]>("cameras", 7 * 24 * 3600000));
  const [cameras, setCameras] = useState<CameraFeature[]>(() => savedCameras?.value ?? []);
  const [cameraStatus, setCameraStatus] = useState<LoadStatus>(() => ({
    message: savedCameras ? `${savedCameras.value.length} cámaras · guardadas, actualizando…` : "Cargando…",
    isError: false,
  }));
  // The place picked in the address search; MapView draws it and its popup lists the nearest cameras.
  const [pickedPlace, setPickedPlace] = useState<ResolvedPlace | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  // With a bus camera open the page does not reload by itself: it would cut the video in the middle of an incident.
  // Neither while a bus is recording one, which is still in memory.
  const isWatchingBusCameras: boolean = isBusCamerasAllowed && settings.openBusCameras.length > 0;
  const [isRecordingIncident, setIsRecordingIncident] = useState<boolean>(false);
  const appUpdate: AppUpdate = useAppUpdate(isWatchingBusCameras || isRecordingIncident);
  // Re-renders "hace X min" texts twice a minute.
  const [now, setNow] = useState<number>(Date.now());
  const toastCounterReference = useRef<number>(0);
  // Read by showToast (created once) to know whether the notification drawer is open right now.
  const isAlertsDrawerOpenReference = useRef<boolean>(false);
  isAlertsDrawerOpenReference.current = isAlertsDrawerOpen;
  const settingsReference = useRef(settings);
  settingsReference.current = settings;
  // The current Waze area filter, for the new-event handler (which is created before the cameras load).
  const areaFilterReference = useRef<WazeAreaFilter | null>(null);

  // Applies the chosen theme to the whole page (theme.css switches its tokens on data-theme="dark").
  useEffect(() => {
    document.documentElement.dataset.theme = settings.isDarkMode ? "dark" : "light";
  }, [settings.isDarkMode]);

  // "Modo navidad": a separate festive skin over the normal theme (src/styles/navidad.css, src/festive).
  // The burst only plays when the user turns it on, not when the page loads with it already on.
  // After the season ends (src/festive/festiveSeason.ts) the saved choice is kept but not applied.
  const isFestiveActive: boolean = settings.isFestiveMode && isFestiveSeasonOpen();
  const wasFestiveReference = useRef<boolean>(isFestiveActive);
  useEffect(() => {
    if (!isFestiveActive) {
      delete document.documentElement.dataset.festive;
      wasFestiveReference.current = false;
      return undefined;
    }
    document.documentElement.dataset.festive = "on";
    if (!wasFestiveReference.current) playFestiveBurst();
    wasFestiveReference.current = true;
    return startFestiveClickSparkles();
  }, [isFestiveActive]);

  useEffect(() => {
    const timer: number = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  // Closing a toast (timeout, click, "Descartar", the thing recovered): it slides out to the right first, then goes.
  const leaveToasts = useCallback((shouldLeave: (toast: Toast) => boolean): void => {
    setToasts((previous: Toast[]) => previous.map((item: Toast) => (shouldLeave(item) ? { ...item, isLeaving: true } : item)));
    window.setTimeout(() => setToasts((previous: Toast[]) => previous.filter((item: Toast) => !(item.isLeaving && shouldLeave(item)))), TOAST_EXIT_MILLISECONDS);
  }, []);
  // A persistent toast ignores the duration and waits for its dismiss button.
  const showToast = useCallback((toast: Omit<Toast, "toastIdentifier">, durationMilliseconds: number): void => {
    if (!toast.isFeedback && isStartingUp()) {
      heldStartupAlertCount += 1;
      return;
    }
    // With the notification drawer open the news go straight to its list (highlighted there), so no toast on top.
    if (!toast.isFeedback && isAlertsDrawerOpenReference.current) return;
    const toastIdentifier: number = ++toastCounterReference.current;
    // Every notification has the same two lines; the ones without their own detail get the time (confirmations stay one line).
    const detail: string | undefined = toast.detail ?? (toast.isFeedback ? undefined : `Mapa CGM · ${formatClockTime(Date.now())}`);
    setToasts((previous: Toast[]) => [...previous.filter((item: Toast) => !toast.topicKey || item.topicKey !== toast.topicKey), { ...toast, detail, toastIdentifier }]);
    if (toast.isPersistent) return;
    window.setTimeout(() => leaveToasts((item: Toast) => item.toastIdentifier === toastIdentifier), durationMilliseconds);
  }, [leaveToasts]);
  const dismissToastsOfTopic = useCallback((topicKey: string): void => {
    leaveToasts((item: Toast) => item.topicKey === topicKey);
  }, [leaveToasts]);

  const notify = useCallback((message: string, isOk: boolean): void => {
    showToast({ text: message, iconName: isOk ? "check" : "x", color: isOk ? "#16a34a" : "#db2424", eventIdentifier: null, isFeedback: true }, 2500);
  }, [showToast]);

  // New events from the server: toasts, sound and browser notification, only for the kinds this user follows.
  const handleNewEvents = useCallback((newEvents: TrackedEvent[], otherEvents: TrackedEvent[]): void => {
    const currentSettings = settingsReference.current;
    const areaFilter: WazeAreaFilter | null = areaFilterReference.current;
    const isCovered = (trackedEvent: TrackedEvent): boolean => !areaFilter || (areaFilter.isEventCovered(trackedEvent) && !areaFilter.isStale(trackedEvent.publishedAt));
    const coveredEvents: TrackedEvent[] = newEvents.filter(isCovered);
    // Nor is an event that someone already marked "Visto" or "No ubicable" when it first arrives here.
    // One more report of an incident already on the map (or seen in the last 3 hours) is not announced.
    const watchedEvents: TrackedEvent[] = (currentSettings.combineSimilarReports ? selectNewIncidents(coveredEvents, otherEvents.filter(isCovered)) : coveredEvents)
      .filter((trackedEvent: TrackedEvent) => !trackedEvent.review)
      .filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? currentSettings.watchAccidents : currentSettings.watchStopped));
    if (!watchedEvents.length) return;
    if (watchedEvents.length <= 3) {
      watchedEvents.forEach((trackedEvent: TrackedEvent) =>
        showToast({ text: describeEvent(trackedEvent), detail: `Reportado ${formatClockTime(trackedEvent.publishedAt || trackedEvent.firstSeenAt)} · ${formatTimeAgo(trackedEvent.publishedAt || trackedEvent.firstSeenAt)}${trackedEvent.city ? ` · ${trackedEvent.city}` : ""}`, iconName: trackedEvent.iconName, color: trackedEvent.color, eventIdentifier: trackedEvent.identifier }, 9000),
      );
    } else {
      showToast({ text: `${watchedEvents.length} eventos nuevos`, iconName: "bell", color: "#287c8a", eventIdentifier: null }, 9000);
    }
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        new Notification(watchedEvents.length === 1 ? describeEvent(watchedEvents[0]) : `${watchedEvents.length} eventos nuevos`, { body: "Mapa CGM" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);

  // Sensor down / back up: a toast (clicking it frames the sensor), a sound and a browser notice, like a new event.
  const handleSensorChanges = useCallback((changes: SensorChange[]): void => {
    const currentSettings = settingsReference.current;
    // Like UTE: only announced with the switch on or with "Mantener sensores en rojo".
    if (!currentSettings.showSensors && !currentSettings.keepDownSensors) return;
    changes.slice(0, 4).forEach(({ sensor, hasGoneDown }: SensorChange) => {
      showToast(
        { text: `${hasGoneDown ? "Sensor caído" : "Sensor de nuevo en línea"} · ${sensor.name}`, detail: `Acyclica · ${formatClockTime(Date.now())}`, iconName: hasGoneDown ? "wifi-off" : "radio", color: hasGoneDown ? "#db2424" : "#16a34a", eventIdentifier: null, coordinates: sensor.coordinates },
        hasGoneDown ? 15000 : 9000,
      );
    });
    if (changes.length > 4) showToast({ text: `${changes.length} sensores cambiaron de estado`, iconName: "radio", color: "#287c8a", eventIdentifier: null }, 9000);
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        const first: SensorChange = changes[0];
        new Notification(changes.length === 1 ? `${first.hasGoneDown ? "Sensor caído" : "Sensor en línea"}: ${first.sensor.name}` : `${changes.length} sensores cambiaron de estado`, { body: "Mapa CGM · Acyclica" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  const sensorStatus = useSensorStatus(handleSensorChanges);

  // UTE zone that turned red (10 % or more of its customers without power) or stopped being red: a toast per zone
  // (clicking it frames the zone), the sound and a browser notice. A red toast stays until "Descartar" or until
  // the zone is no longer red. Only while the "UTE" switch or its "Mantener zonas rojas" option is on.
  const handleUteChanges = useCallback((allChanges: UteZoneChange[]): void => {
    const currentSettings = settingsReference.current;
    // Zones outside the Waze area ("Zona de Waze" in the sidebar) are ignored, like the Waze events there.
    const areaFilter: WazeAreaFilter | null = areaFilterReference.current;
    const changes: UteZoneChange[] = areaFilter ? allChanges.filter((change: UteZoneChange) => areaFilter.isPointCovered(change.zone.center)) : allChanges;
    if (!changes.length) return;
    const describe = ({ zone, hasTurnedRed }: UteZoneChange): string =>
      hasTurnedRed ? `Corte de luz UTE · ${zone.name} · ${zone.affectedPercent.toFixed(0)} % sin luz` : `UTE · ${zone.name} ya no está en rojo`;
    changes.forEach((change: UteZoneChange) => {
      const topicKey: string = `ute:${change.zone.identifier}`;
      if (!change.hasTurnedRed) dismissToastsOfTopic(topicKey);
    });
    if (changes.length <= 4) {
      changes.forEach((change: UteZoneChange) => {
        showToast(
          {
            text: describe(change), iconName: "zap", color: change.hasTurnedRed ? "#db2424" : "#16a34a", eventIdentifier: null, coordinates: change.zone.center,
            isPersistent: change.hasTurnedRed, topicKey: change.hasTurnedRed ? `ute:${change.zone.identifier}` : undefined,
          },
          9000,
        );
      });
    } else {
      const redCount: number = changes.filter((change: UteZoneChange) => change.hasTurnedRed).length;
      showToast({ text: `UTE: ${changes.length} zonas cambiaron · ${redCount} en rojo`, iconName: "zap", color: "#db2424", eventIdentifier: null, isPersistent: redCount > 0 }, 15000);
    }
    if (currentSettings.playSound && changes.some((change: UteZoneChange) => change.hasTurnedRed)) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        new Notification(changes.length === 1 ? describe(changes[0]) : `UTE: ${changes.length} zonas cambiaron`, { body: "Mapa CGM · UTE" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast, dismissToastsOfTopic]);
  const uteStatus = useUteOutages(settings.showUte || settings.keepUteRedZones, handleUteChanges);

  // Omnia controller out of "On" / back to "On" (always, with or without the "Controladores Omnia" switch): a toast per controller
  // (clicking it frames the corner), the sound and a browser notice. Many at once (the first poll, or a power
  // cut in a zone) become one summary toast. Controllers matter most, so an alarm toast stays until "Descartar"
  // is clicked; it also goes away by itself when that controller is back in "On".
  const handleControllerChanges = useCallback((changes: ControllerChange[]): void => {
    const currentSettings = settingsReference.current;
    // Like sensors: only announced with the switch on or with "Mantener controladores fuera de On".
    if (!currentSettings.watchControllers && !currentSettings.keepDownControllers) return;
    const describe = ({ controller }: ControllerChange): string =>
      controller.isAlarm ? `Controlador ${controller.shortNumber} en ${controller.status} · ${controller.intersection}` : `Controlador ${controller.shortNumber} de nuevo en ${NORMAL_CONTROLLER_STATUS} · ${controller.intersection}`;
    if (changes.length <= 4) {
      changes.forEach((change: ControllerChange) => {
        const { controller } = change;
        const topicKey: string = `controller:${controller.identifier}`;
        if (!controller.isAlarm) dismissToastsOfTopic(topicKey);
        showToast(
          {
            text: describe(change), iconName: "traffic-light", color: controller.isAlarm ? controllerStatusColor(controller.status) : "#16a34a", eventIdentifier: null, coordinates: controller.coordinates,
            isPersistent: controller.isAlarm, topicKey: controller.isAlarm ? topicKey : undefined,
          },
          9000,
        );
      });
    } else {
      changes.filter((change: ControllerChange) => !change.controller.isAlarm).forEach((change: ControllerChange) => dismissToastsOfTopic(`controller:${change.controller.identifier}`));
      const alarmCount: number = changes.filter((change: ControllerChange) => change.controller.isAlarm).length;
      showToast({ text: `${changes.length} controladores cambiaron de estado · ${alarmCount} fuera de On`, iconName: "traffic-light", color: "#db2424", eventIdentifier: null, isPersistent: alarmCount > 0 }, 15000);
    }
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        new Notification(changes.length === 1 ? describe(changes[0]) : `${changes.length} controladores cambiaron de estado`, { body: "Mapa CGM · Omnia" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast, dismissToastsOfTopic]);
  // Omnia is always read (through the CGM Conector): controllers out of "On" show and announce whatever the
  // "Controladores Omnia" switch says; the switch only adds the ones in "On".
  const controllerStatus = useControllerStatus(true, handleControllerChanges);
  // Keeps the day's controllers off or flashing for the "Reporte de tránsito" document.
  useControllerDayLog(controllerStatus);
  // Antel / UTE service numbers shown in the controller popup (private, fetched behind the sign-in).
  const serviceDirectory = useServiceDirectory();

  // This operator's "Recientes" inbox (src/hooks/useClearedRecents.ts). A controller back in "On" is forgotten
  // there, so its next failure shows again even with the same status.
  const clearedRecents = useClearedRecents();
  const { forgetPrefixes: forgetRecentPrefixes } = clearedRecents;
  useEffect(() => {
    if (!controllerStatus.loadedAt) return;
    forgetRecentPrefixes(
      controllerStatus.controllers.filter((controller: OmniaController) => !controller.isAlarm).flatMap((controller: OmniaController) => [recentKeys.controllerPrefix(controller.identifier), recentKeys.controllerBusPrefix(controller.identifier)]),
    );
  }, [controllerStatus.controllers, controllerStatus.loadedAt, forgetRecentPrefixes]);
  // Every controller out of "On" gets its web checked ahead of time, gently (controllerWebStatus.ts), so its popup
  // already says whether the controller's page answers.
  useEffect(() => {
    if (!controllerStatus.loadedAt) return;
    scheduleControllerWebChecks(controllerStatus.controllers.filter((controller: OmniaController) => controller.isAlarm).map((controller: OmniaController) => controller.identifier));
  }, [controllerStatus.controllers, controllerStatus.loadedAt]);

  // New traffic-light reports from the intake sheet: a toast per report (clicking it frames the corner, when it
  // could be placed), the sound and a browser notice, like a new event. Only while the "Semáforos" switch is on.
  const handleNewTrafficLightReports = useCallback((reports: TrafficLightReport[]): void => {
    const currentSettings = settingsReference.current;
    reports.slice(0, 4).forEach((report: TrafficLightReport) => {
      const where: string = report.place?.label || report.locationText || "sin ubicación";
      showToast(
        {
          text: `Semáforo · ${report.reason || "reporte"} · ${where}${report.place?.coordinates ? "" : report.place ? " (sin ubicar)" : " (buscando ubicación)"}`,
          detail: `Reportado ${formatClockTime(report.reportedAt)} · ${formatTimeAgo(report.reportedAt)}`,
          iconName: "traffic-light",
          color: TRAFFIC_LIGHT_COLORS[report.statusKind],
          eventIdentifier: null,
          coordinates: report.place?.coordinates ?? undefined,
        },
        12000,
      );
    });
    if (reports.length > 4) showToast({ text: `${reports.length} reportes de semáforos nuevos`, iconName: "traffic-light", color: TRAFFIC_LIGHT_COLORS.new, eventIdentifier: null }, 9000);
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        const first: TrafficLightReport = reports[0];
        new Notification(reports.length === 1 ? `Semáforo: ${first.reason || "reporte"}` : `${reports.length} reportes de semáforos`, { body: reports.length === 1 ? first.place?.label || first.locationText : "Mapa CGM" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  // Always polled: the "Semáforos" switch only hides the map layer, notices and the alerts drawer keep working.
  const trafficLights = useTrafficLightReports(true, settings.userName, handleNewTrafficLightReports);

  // Whether the incidents are recorded by themselves, which goes on with the page out of view. Known further down.
  const [recordsIncidents, setRecordsIncidents] = useState<boolean>(false);
  const sharedState = useSharedState(settings.userName, handleNewEvents, recordsIncidents);

  // Ends the startup calm 20 s after the first Waze data (see STARTUP_SETTLE_MILLISECONDS), then shows one
  // summary of what was held back.
  const hasWazeData: boolean = Boolean(sharedState.wazeSnapshot);
  useEffect(() => {
    if (hasWazeData) startupEndsAt = Math.min(startupEndsAt, Date.now() + STARTUP_SETTLE_MILLISECONDS);
  }, [hasWazeData]);
  useEffect(() => {
    const timer: number = window.setInterval(() => {
      if (isStartingUp()) return;
      window.clearInterval(timer);
      if (heldStartupAlertCount === 0) return;
      const count: number = heldStartupAlertCount;
      heldStartupAlertCount = 0;
      showToast({ text: `Mapa cargado · ${count} ${count === 1 ? "aviso pendiente" : "avisos pendientes"} al abrir: están en Recientes`, iconName: "bell", color: "#0f766e", eventIdentifier: null }, 12000);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [showToast]);

  // Pulled out so callbacks depend on the stable function, not on the state object that changes every render.
  const sendReview = sharedState.sendReview;
  const sendView = sharedState.sendView;
  const busSession = useBusSession(map);

  // With the CGM Conector installed the works load even while the layer is off, so stopped vehicles can be
  // checked against them ("Posible evento previsto"); the map only draws them while the layer is on.
  // Vía pública is read only through the CGM Conector: without it the layer is hidden and nothing is fetched.
  const hasConnector: boolean = isConnectorInstalled();
  const viaPublica = useViaPublica(hasConnector, settings.viaPublicaStates, settings.viaPublicaKind);
  const mapWorks: ViaPublicaWork[] = hasConnector && settings.showViaPublica ? viaPublica.works : [];

  // Server-side errors (for example a review on an expired event) appear as toasts.
  useEffect(() => {
    if (sharedState.lastServerError) notify(sharedState.lastServerError.message, false);
  }, [sharedState.lastServerError, notify]);

  // My Maps loads every time the app opens; no manual refresh needed.
  useEffect(() => {
    loadCameras(!savedCameras)
      .then((loadedCameras: CameraFeature[]) => {
        // The same list keeps the same array, so the map does not redraw its 600+ pins for nothing.
        setCameras((previous: CameraFeature[]) => (JSON.stringify(previous) === JSON.stringify(loadedCameras) ? previous : loadedCameras));
        writeCached("cameras", loadedCameras);
        setCameraStatus({ message: `${loadedCameras.length} cámaras · ${formatClockTime(Date.now())}`, isError: false });
      })
      .catch((error: unknown) => {
        // With a saved copy on screen the failure is only a note; the cameras stay usable.
        const reason: string = error instanceof Error ? error.message : String(error);
        setCameraStatus(savedCameras ? { message: `${savedCameras.value.length} cámaras guardadas · ${friendlyLoadError(reason)}`, detail: reason, isError: true } : { message: friendlyLoadError(reason), detail: reason, isError: true });
      });
    // Only the first open loads the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Which Waze reports count (sidebar "Zona de Waze", src/waze/wazeArea.ts).
  const areaFilter: WazeAreaFilter = useMemo(
    () =>
      createWazeAreaFilter(
        { wazeArea: settings.wazeArea, hideWazeRoutes: settings.hideWazeRoutes },
        cameras.map((camera: CameraFeature) => camera.coordinates),
      ),
    [settings.wazeArea, settings.hideWazeRoutes, cameras],
  );
  areaFilterReference.current = areaFilter;

  // The UTE zones inside that same area: the ones outside are neither drawn nor counted as red.
  const coveredUteZones: UteZone[] = useMemo(() => uteStatus.zones.filter((zone: UteZone) => areaFilter.isPointCovered(zone.center)), [uteStatus.zones, areaFilter]);
  const coveredUteRedCount: number = useMemo(() => coveredUteZones.filter((zone: UteZone) => zone.level === 5).length, [coveredUteZones]);

  // Which events are past the age limit right now, as text. The clock ticks twice a minute, but the answer
  // rarely changes; the two memos below depend on this text instead of on `now`, so they keep the same objects
  // between ticks and the map does not redraw every Waze pin and line (and the open popup does not re-render).
  const staleSignature: string =
    (sharedState.wazeSnapshot?.alerts ?? []).filter((alert: WazeAlertFeature) => alert.priorityKind && areaFilter.isStale(alert.publishedAt, now)).map((alert: WazeAlertFeature) => alert.identifier).join("|") +
    "#" +
    sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => areaFilter.isStale(trackedEvent.publishedAt, now)).map((trackedEvent: TrackedEvent) => trackedEvent.identifier).join("|");

  // The shared accidents and stopped vehicles inside the area that Waze reports right now (drawer, unread
  // count, map rings, search). There is no history: the server keeps an ended event for three hours, in
  // case Waze sends it again, and it leaves these lists as soon as it ends (`endedIncidents` keeps it for "Detalle" a while).
  // With "Combinar reportes similares" on, several reports of one incident show as one event: the earliest,
  // with `memberIdentifiers` (src/waze/eventGroups.ts); the other reports' pins are hidden.
  const groupedEvents: GroupedEvents = useMemo(
    () =>
      groupEvents(
        sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.isActive && areaFilter.isEventCovered(trackedEvent) && !areaFilter.isStale(trackedEvent.publishedAt, now)),
        settings.combineSimilarReports,
        // Reports that already left the feed but are still kept: remembered so a re-sent report joins its incident.
        sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => !trackedEvent.isActive && areaFilter.isEventCovered(trackedEvent) && !areaFilter.isStale(trackedEvent.publishedAt, now)),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sharedState.trackedEvents, areaFilter, staleSignature, settings.combineSimilarReports],
  );
  const trackedEvents: TrackedEvent[] = groupedEvents.events;

  // The ones that ended a short while ago: in "Detalle" they say "Se retiró". The polls bring new
  // arrays every few seconds, so the list only changes with what is drawn, or the text under the mouse would blink.
  const endedNow: TrackedEvent[] = selectEndedIncidents(
    sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => !trackedEvent.isActive && areaFilter.isEventCovered(trackedEvent) && !areaFilter.isStale(trackedEvent.publishedAt, now)),
    trackedEvents,
    now,
  );
  const endedSignature: string = JSON.stringify(endedNow);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const endedIncidents: TrackedEvent[] = useMemo(() => endedNow, [endedSignature]);
  // What Waze drops leaves the map at once. One that an operator marked keeps a faded pin, to take it back ("Deshacer").
  const markedGoneIncidents: TrackedEvent[] = useMemo(() => endedIncidents.filter((incident: TrackedEvent) => Boolean(incident.solvedAt)), [endedIncidents]);

  // The Waze feed inside the covered area. Accidents and stopped vehicles older than the limit become ordinary
  // reports: same pin family as the rest, no blinking, no review buttons.
  const wazeSnapshot: WazeSnapshot | null = useMemo(() => {
    const snapshot: WazeSnapshot | null = sharedState.wazeSnapshot;
    if (!snapshot) return null;
    const hiddenKinds: Set<string> = new Set(settings.wazeHiddenKinds);
    const endedIdentifiers: Set<string> = new Set(sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => !trackedEvent.isActive).map((trackedEvent: TrackedEvent) => trackedEvent.identifier));
    const correctedPointByIdentifier: Map<string, LatitudeLongitude> = new Map(trackedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.validatedCoordinates).map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent.validatedCoordinates!]));
    const changedKindByIdentifier: Map<string, PriorityEventKind> = new Map(trackedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.wazeKind).map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent.kind]));
    const groupSizeByIdentifier: Map<string, number> = new Map(trackedEvents.map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent.memberIdentifiers?.length ?? 1]));
    // With combining on, Waze traffic-light faults are merged by corner, and the ones at a corner that already has
    // an open sheet report or an alarmed Omnia controller are left to that incident (its popup lists them under
    // "Fuentes", src/trafficLights/incidentSources.ts), so one corner shows one traffic-light pin.
    const incidentPoints: LatitudeLongitude[] = [
      ...trafficLights.groups.filter((group: TrafficLightGroup) => group.statusKind !== "resolved").map((group: TrafficLightGroup) => group.coordinates),
      ...controllerStatus.controllers.filter((controller: OmniaController) => controller.isAlarm).map((controller: OmniaController) => controller.coordinates),
    ];
    const isCoveredFault = (alert: WazeAlertFeature): boolean =>
      isWazeTrafficLightFault(alert) && incidentPoints.some((point: LatitudeLongitude) => distanceMeters(point, alert.coordinates) <= SAME_INCIDENT_METERS);
    // A Waze fault is also left off the map when an operator marked it "Ya funciona" (shared with everyone),
    // or when the Omnia controller of that corner is in "On": the fault looks fixed, and Waze often keeps the
    // report for hours after.
    const removedFaultKeys: Set<string> = new Set(trafficLights.removedWazeFaultKeys);
    const workingControllerPoints: LatitudeLongitude[] = controllerStatus.controllers
      .filter((controller: OmniaController) => !controller.isAlarm)
      .map((controller: OmniaController) => controller.coordinates);
    const isSettledFault = (alert: WazeAlertFeature): boolean =>
      isWazeTrafficLightFault(alert) &&
      (removedFaultKeys.has(wazeFaultMarkKey(alert.identifier)) || workingControllerPoints.some((point: LatitudeLongitude) => distanceMeters(point, alert.coordinates) <= SAME_INCIDENT_METERS));
    const mergeAlerts = (alerts: WazeAlertFeature[]): WazeAlertFeature[] => (settings.combineSimilarReports ? mergeTrafficLightFaults(alerts.filter((alert: WazeAlertFeature) => !isCoveredFault(alert))) : alerts);
    return {
      ...snapshot,
      alerts: mergeAlerts(snapshot.alerts
        .filter(areaFilter.isAlertCovered)
        .filter((alert: WazeAlertFeature) => !groupedEvents.hiddenIdentifiers.has(alert.identifier))
        // Ended in the shared list: Waze can still have the ones marked as gone, and the page's copy of it can be a
        // minute old.
        .filter((alert: WazeAlertFeature) => !endedIdentifiers.has(alert.identifier))
        .filter((alert: WazeAlertFeature) => isAlertKindShown(alert, hiddenKinds))
        .filter((alert: WazeAlertFeature) => !isSettledFault(alert))
        .map((alert: WazeAlertFeature) => (alert.priorityKind && areaFilter.isStale(alert.publishedAt) ? { ...alert, priorityKind: null, color: "#57534e" } : alert))
        // One that an operator changed to an accident or a stopped vehicle looks like that.
        .map((alert: WazeAlertFeature) => withAlertKind(alert, changedKindByIdentifier.get(alert.identifier)))
        // Where an operator corrected the incident ("Reubicar"), the pin follows.
        .map((alert: WazeAlertFeature) => (correctedPointByIdentifier.get(alert.identifier) ? { ...alert, coordinates: correctedPointByIdentifier.get(alert.identifier)! } : alert))
        .map((alert: WazeAlertFeature) => {
          const reportCount: number = groupSizeByIdentifier.get(alert.identifier) ?? 1;
          return reportCount > 1 ? { ...alert, reportCount } : alert;
        })),
      lines: snapshot.lines.filter(areaFilter.isLineCovered).filter((line: WazeLineFeature) => isLineKindShown(line, hiddenKinds)),
    };
    // `staleSignature` re-checks the age limit as time passes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedState.wazeSnapshot, areaFilter, staleSignature, settings.wazeHiddenKinds, settings.combineSimilarReports, groupedEvents, trafficLights.groups, trafficLights.removedWazeFaultKeys, controllerStatus.controllers]);

  // "Avisar demoras": like the other notices, they do not depend on what the map draws ("Qué mostrar"). What Waze has
  // had for more than 12 hours, such as a street closed for days, does not bring one, as with incidents.
  const announcesSlowTraffic: boolean = settings.slowTrafficLevels.length > 0;
  const coveredAlerts: WazeAlertFeature[] = useMemo(
    () => (announcesSlowTraffic ? (sharedState.wazeSnapshot?.alerts ?? []).filter((alert: WazeAlertFeature) => areaFilter.isAlertCovered(alert) && !areaFilter.isStale(alert.publishedAt)) : []),
    [announcesSlowTraffic, sharedState.wazeSnapshot, areaFilter],
  );
  const coveredLines: WazeLineFeature[] = useMemo(
    () => (announcesSlowTraffic ? (sharedState.wazeSnapshot?.lines ?? []).filter((line: WazeLineFeature) => areaFilter.isLineCovered(line) && !areaFilter.isStale(line.publishedAt)) : []),
    [announcesSlowTraffic, sharedState.wazeSnapshot, areaFilter],
  );
  const isNearCameraForSlowTraffic = useMemo(
    () => createCameraProximity(cameras.map((camera: CameraFeature) => camera.coordinates), SLOW_TRAFFIC_CAMERA_RADIUS_METERS),
    [cameras],
  );
  // Without the cameras loaded there is nothing to be close to, so nothing is announced yet.
  const slowTraffic: SlowTraffic[] | null = useMemo(
    () => (announcesSlowTraffic && hasWazeData ? findSlowTraffic(coveredAlerts, coveredLines, settings.slowTrafficLevels, isNearCameraForSlowTraffic) : null),
    [announcesSlowTraffic, hasWazeData, coveredAlerts, coveredLines, settings.slowTrafficLevels, isNearCameraForSlowTraffic],
  );
  const announceableSlowTraffic: SlowTraffic[] | null = useBusStreetNotices(slowTraffic, settings.slowTrafficBusStreetsOnly, canReachTransportLines);
  const announceSlowTraffic = useCallback((newNotices: SlowTrafficNotice[]): void => {
    const currentSettings = settingsReference.current;
    const summary: string = newNotices.length === 1 ? describeSlowTraffic(newNotices[0]) : `${newNotices.length} demoras`;
    if (newNotices.length <= 3) {
      newNotices.forEach((notice: SlowTrafficNotice) => showToast({ text: describeSlowTraffic(notice), detail: notice.detail, iconName: "turtle", color: notice.color, eventIdentifier: null, slowTrafficNotice: notice }, 9000));
    } else {
      showToast({ text: summary, detail: "Están en Recientes", iconName: "turtle", color: "#dc2626", eventIdentifier: null }, 9000);
    }
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        new Notification(summary, { body: "Mapa CGM · Waze" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  const slowTrafficNotices: SlowTrafficNotice[] = useSlowTrafficNotices(announceableSlowTraffic, announceSlowTraffic);

  // Streets and corners of every accident and stopped vehicle are looked up as soon as it appears, two at a
  // time, so its drawer and its "Copiar información" / "Copiar fila" are ready when the operator opens it.
  // The answers live in streetLookup.ts's shared memory; a failed lookup is tried again on the next change.
  useEffect(() => {
    const waiting: TrackedEvent[] = trackedEvents.filter((trackedEvent: TrackedEvent) => !knownLocation(trackedEvent.coordinates, trackedEvent.street));
    if (!waiting.length) return;
    let isCancelled: boolean = false;
    const runWorker = async (): Promise<void> => {
      while (!isCancelled && waiting.length) {
        const trackedEvent: TrackedEvent = waiting.shift() as TrackedEvent;
        await lookUpLocation(trackedEvent.coordinates, trackedEvent.street).catch(() => undefined);
      }
    };
    void Promise.all([runWorker(), runWorker()]);
    return () => {
      isCancelled = true;
    };
  }, [trackedEvents]);

  // Fast lookups for the popup and selection coordinates. What the map hides is there too while slow traffic is
  // announced, so its notices can always be opened.
  const alertsByIdentifier: Map<string, WazeAlertFeature> = useMemo(
    () => new Map([...coveredAlerts.filter((alert: WazeAlertFeature) => alert.alertType === "JAM"), ...(wazeSnapshot?.alerts ?? [])].map((alert: WazeAlertFeature) => [alert.identifier, alert])),
    [wazeSnapshot, coveredAlerts],
  );
  const linesByIdentifier: Map<string, WazeLineFeature> = useMemo(
    () => new Map([...coveredLines, ...(wazeSnapshot?.lines ?? [])].map((line: WazeLineFeature) => [line.identifier, line])),
    [wazeSnapshot, coveredLines],
  );
  const eventsByIdentifier: Map<string, TrackedEvent> = useMemo(
    // Every report of a group leads to the group, so a hidden report found by search opens the combined event,
    // and so does the toast of a report that Waze has since replaced with another one.
    () => new Map([...endedIncidents, ...trackedEvents].flatMap((trackedEvent: TrackedEvent) => incidentIdentifiersOf(trackedEvent, trackedEvent.identifier).map((identifier: string): [string, TrackedEvent] => [identifier, trackedEvent]))),
    [trackedEvents, endedIncidents],
  );
  const camerasByIdentifier: Map<string, CameraFeature> = useMemo(() => new Map(cameras.map((camera: CameraFeature) => [camera.identifier, camera])), [cameras]);
  const worksByIdentifier: Map<string, ViaPublicaWork> = useMemo(
    () => new Map(viaPublica.works.map((work: ViaPublicaWork) => [work.identifier, work])),
    [viaPublica.works],
  );

  const trafficLightGroupsByIdentifier: Map<string, TrafficLightGroup> = useMemo(
    () => new Map(trafficLights.groups.map((group: TrafficLightGroup) => [group.identifier, group])),
    [trafficLights.groups],
  );
  // A corner leaves the map as soon as its rows are answered in the sheet: its popup closes with it.
  useEffect(() => {
    if (!trafficLights.loadedAt) return;
    setSelection((previous) => (previous?.kind === "trafficLight" && !trafficLightGroupsByIdentifier.has(previous.identifier) ? null : previous));
  }, [trafficLightGroupsByIdentifier, trafficLights.loadedAt]);
  const controllersByIdentifier: Map<string, OmniaController> = useMemo(
    () => new Map(controllerStatus.controllers.map((controller: OmniaController) => [controller.identifier, controller])),
    [controllerStatus.controllers],
  );
  // For the marks, which take the status of the moment of the click.
  const controllersByIdentifierReference = useRef<Map<string, OmniaController>>(controllersByIdentifier);
  controllersByIdentifierReference.current = controllersByIdentifier;
  const sensorsByIdentifier: Map<string, AcyclicaSensor> = useMemo(
    () => new Map(sensorStatus.sensors.map((sensor: AcyclicaSensor) => [String(sensor.identifier), sensor])),
    [sensorStatus.sensors],
  );

  // The points this operator added with a right click, only in this browser.
  const ownPoints: OwnPoints = useOwnPoints();

  // Where the popup should sit for the current selection.
  const selectionCoordinates: LatitudeLongitude | null = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "alert") return alertsByIdentifier.get(selection.identifier)?.coordinates ?? eventsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "event") return eventsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "camera") return camerasByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "place") return pickedPlace?.coordinates ?? null;
    if (selection.kind === "ownPoint") return ownPoints.points.find((point: OwnPoint) => point.identifier === selection.identifier)?.coordinates ?? null;
    if (selection.kind === "work") return worksByIdentifier.get(selection.identifier)?.center ?? null;
    if (selection.kind === "sensor") return sensorsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "controller") return controllersByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "trafficLight") return trafficLightGroupsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "transport") return transportHit?.coordinates ?? null;
    const lineCoordinates: LatitudeLongitude[] | undefined = linesByIdentifier.get(selection.identifier)?.coordinates;
    return lineCoordinates ? lineCoordinates[Math.floor(lineCoordinates.length / 2)] : null;
  }, [selection, transportHit, alertsByIdentifier, eventsByIdentifier, camerasByIdentifier, linesByIdentifier, pickedPlace, ownPoints.points, worksByIdentifier, sensorsByIdentifier, controllersByIdentifier, trafficLightGroupsByIdentifier]);

  // "Buses OTTO" (src/busCameras/useBusCameras.ts): a click on a camera bus of the map opens its live video in the
  // drawer. The newest camera goes first, where it is seen without scrolling.
  const openBusCameras: CameraBus[] = settings.openBusCameras;
  // How many times each camera was clicked on the map since the drawer opened; every click tries a cut video again.
  const [playRequests, setPlayRequests] = useState<Record<string, number>>({});
  // The bus last clicked on the map or located from the drawer: its camera is the marked one of the drawer, and without
  // a camera it is marked on the map while it goes to the incident. It is kept through a reload.
  const [chosenBusIdentifier, setChosenBusIdentifier] = useState<string | null>(readStoredChosenBus);
  useEffect(() => storeChosenBus(chosenBusIdentifier), [chosenBusIdentifier]);
  // Every bus with an open camera stays on the map, marked and with its route.
  const openCameraIdentifiers: string[] = useMemo(
    () => (isBusCamerasAllowed ? openBusCameras.map((bus: CameraBus) => bus.identifier) : []),
    [isBusCamerasAllowed, openBusCameras],
  );
  const openBusCamera = useCallback((bus: CameraBus): void => {
    setChosenBusIdentifier(bus.identifier);
    setIsBusCamerasOpen(true);
    setPlayRequests((previous: Record<string, number>) => ({ ...previous, [bus.identifier]: (previous[bus.identifier] ?? 0) + 1 }));
    if (openBusCameras.some((openBus: CameraBus) => openBus.identifier === bus.identifier)) return;
    updateSettings({ openBusCameras: [bus, ...openBusCameras].slice(0, MAXIMUM_OPEN_BUS_CAMERAS) });
  }, [openBusCameras, updateSettings]);
  // The city's feed knows the line each bus is running; the camera platform only knows the bus.
  const cityBusesByKey: Map<string, BusPosition> = useMemo(
    () => new Map(busSession.latestBuses.map((bus: BusPosition) => [cityBusKey(bus.company, bus.fleetNumber), bus])),
    [busSession.latestBuses],
  );
  // Where the buses may be going: the selected Waze report, followed event, controller or traffic light. Rebuilt only when it moves: every update of the
  // Waze feed brings new objects with the same position.
  const incidentCoordinates: LatitudeLongitude | null = selection && BUS_DESTINATION_KINDS.has(selection.kind) ? selectionCoordinates : null;
  const incidentLatitude: number | undefined = incidentCoordinates?.[0];
  const incidentLongitude: number | undefined = incidentCoordinates?.[1];
  const incidentPoint: LatitudeLongitude | null = useMemo(
    () => (incidentLatitude === undefined || incidentLongitude === undefined ? null : [incidentLatitude, incidentLongitude]),
    [incidentLatitude, incidentLongitude],
  );
  // Outside the CGM network the switch is hidden and nothing about these buses runs.
  const hasBusCameraAccess: boolean = useBusCameraAccess(canUseTransportLines);
  // The accidents and stopped vehicles going on, marked or not: their recordings are for everyone.
  const activeIncidents: TrackedEvent[] = useMemo(() => trackedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.isActive), [trackedEvents]);
  // For the report, which leaves out the accidents that are over (src/dayReport/reportContent.ts).
  const incidentEnds: Map<string, number | null> = useMemo(
    () =>
      new Map([
        ...sharedState.trackedEvents.map((trackedEvent: TrackedEvent): [string, number | null] => [eventRowKey(trackedEvent.identifier), trackedEvent.isActive ? null : trackedEvent.endedAt ?? trackedEvent.lastSeenAt]),
        ...activeIncidents.flatMap((incident: TrackedEvent) => incidentIdentifiersOf(incident, incident.identifier)).map((identifier: string): [string, null] => [eventRowKey(identifier), null]),
      ]),
    [sharedState.trackedEvents, activeIncidents],
  );
  // The incidents of the kinds this operator follows that nobody marked "Visto" or "No ubicable".
  const pendingIncidents: TrackedEvent[] = useMemo(
    () => trackedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.isActive && !trackedEvent.review && (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped)),
    [trackedEvents, settings.watchAccidents, settings.watchStopped],
  );
  // The operator's own points are followed like them, and nobody marks those.
  const recordedIncidents: TrackedEvent[] = useMemo(() => [...ownPoints.events, ...activeIncidents], [ownPoints.events, activeIncidents]);
  // The controllers that wait for an operator's mark. Before the first answer of the server every one would look unmarked.
  const areControllerMarksKnown: boolean = sharedState.connectionState !== "connecting";
  const announcesDownControllers: boolean = settings.notifyBusesToDownControllers && (settings.watchControllers || settings.keepDownControllers) && areControllerMarksKnown;
  const unmarkedDownControllers: TrackedEvent[] = useMemo(
    () => (announcesDownControllers ? listUnmarkedDownControllers(controllerStatus.controllers, sharedState.controllerMarks) : []),
    [announcesDownControllers, controllerStatus.controllers, sharedState.controllerMarks],
  );
  const followedPoints: TrackedEvent[] = useMemo(() => [...recordedIncidents, ...unmarkedDownControllers], [recordedIncidents, unmarkedDownControllers]);
  const announcedIncidents: TrackedEvent[] = useMemo(
    () => [...(settings.notifyApproachingCameraBuses ? [...ownPoints.events, ...pendingIncidents] : []), ...unmarkedDownControllers],
    [settings.notifyApproachingCameraBuses, ownPoints.events, pendingIncidents, unmarkedDownControllers],
  );
  const watchesForBusNotices: boolean = announcedIncidents.length > 0;
  const busCameras = useBusCameras(map, {
    isOn: hasBusCameraAccess && settings.showCameraBuses,
    usesSharedAccounts: settings.usesSharedOttoAccounts,
    showAll: settings.showAllCameraBuses,
    showApproaching: settings.showApproachingCameraBuses,
    incidentPoint,
    chosenBusIdentifier,
    openCameraIdentifiers,
    watchesForNotices: watchesForBusNotices || recordedIncidents.length > 0,
    worksOutOfView: recordsIncidents,
    cityBusesByKey,
    refreshCityBuses: busSession.refreshNow,
    onOpenBus: openBusCamera,
  });
  // A camera bus on its way to one of those incidents: a toast, the sound and a browser notice, like a new event. Also
  // for an incident that somebody only opened: until it is marked, nobody has seen it.
  const announceBusNotices = useCallback((newNotices: BusNotice[]): void => {
    const currentSettings = settingsReference.current;
    const describe = (notice: BusNotice): string => `Bus a ${notice.distance} · ${describeEvent(notice.incident)}`;
    if (newNotices.length <= 3) {
      newNotices.forEach((notice: BusNotice) => showToast({ text: describe(notice), detail: `${notice.busLabel} · ${notice.route} · tocá para ver la cámara`, iconName: "bus", color: BUS_NOTICE_COLOR, eventIdentifier: notice.incident.identifier, busNotice: notice }, 15000));
    } else {
      showToast({ text: `${newNotices.length} puntos tienen un bus en camino`, iconName: "bus", color: BUS_NOTICE_COLOR, eventIdentifier: null }, 15000);
    }
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        new Notification(newNotices.length === 1 ? describe(newNotices[0]) : `${newNotices.length} puntos tienen un bus en camino`, { body: "Mapa CGM · Buses OTTO" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  const areCameraBusesKnown: boolean = hasBusCameraAccess && settings.showCameraBuses && Boolean(busCameras.sessionKey);
  const incidentApproaches: IncidentApproaches = useIncidentApproaches({
    isOn: areCameraBusesKnown,
    busPositions: busCameras.busPositions,
    cityBuses: busSession.latestBuses,
    incidents: followedPoints,
  });
  const isIncidentSelected: boolean = selection?.kind === "alert" || selection?.kind === "event";
  const incidentRecordings: IncidentRecordingsData = useIncidentRecordings({
    isOn: areCameraBusesKnown,
    sessionKey: busCameras.sessionKey,
    incidents: recordedIncidents,
    approaches: incidentApproaches,
    openCameraIdentifiers,
    busPositions: busCameras.busPositions,
  });
  // "Cerca del punto" on an open camera, for the operator's points, the unmarked controllers and every accident or
  // stopped vehicle that nobody saw yet, selected or not.
  const [nearIncidentSignature, arrivingSignature]: string[] = [[0, NEAR_POINT_METERS], [NEAR_POINT_METERS, ARRIVING_METERS]].map(([from, to]: number[], index: number) => {
    const identifiers: string[] = followedPoints
      .filter((incident: TrackedEvent) => incident.review?.status !== "confirmed")
      .flatMap((incident: TrackedEvent) => incidentApproaches.busesByIncident.get(incident.identifier) ?? [])
      .filter(({ distanceLeft }: ApproachingCameraBus) => distanceLeft > from && distanceLeft <= to)
      .map(({ bus }: ApproachingCameraBus) => bus.identifier);
    return [...new Set([...identifiers, ...(index === 0 ? incidentRecordings.arrivingBusIdentifiers : [])])].sort().join("|");
  });
  const nearIncidentIdentifiers: string[] = useMemo(() => nearIncidentSignature.split("|"), [nearIncidentSignature]);
  const arrivingIdentifiers: string[] = useMemo(() => arrivingSignature.split("|"), [arrivingSignature]);
  useEffect(() => setIsRecordingIncident(incidentRecordings.isRecording), [incidentRecordings.isRecording]);
  useEffect(() => setRecordsIncidents(areCameraBusesKnown), [areCameraBusesKnown]);
  const busNotices: BusNotice[] = useBusNotices({
    isOn: areCameraBusesKnown && watchesForBusNotices,
    approaches: incidentApproaches,
    pendingIncidents: announcedIncidents,
    onAnnounce: announceBusNotices,
  });
  // A bus recorded an incident that somebody had given up on.
  const announceVideoNotices = useCallback((newNotices: VideoNotice[]): void => {
    const currentSettings = settingsReference.current;
    const describe = (notice: VideoNotice): string => `Un bus lo grabó · ${describeEvent(notice.incident)}`;
    newNotices.slice(0, 3).forEach((notice: VideoNotice) => showToast({ text: describe(notice), detail: `Estaba como “No ubicable” · ${notice.recording.busLabel} · tocá para ver la grabación`, iconName: "bus", color: BUS_NOTICE_COLOR, eventIdentifier: notice.incident.identifier, videoNotice: notice }, 15000));
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted" && !isStartingUp()) {
      try {
        new Notification(newNotices.length === 1 ? describe(newNotices[0]) : `${newNotices.length} incidentes no ubicables tienen un video`, { body: "Mapa CGM · Buses OTTO" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  // Also of the incidents that Waze already dropped: the video is still there to be seen.
  const followedEvents: TrackedEvent[] = useMemo(
    () => trackedEvents.filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped)),
    [trackedEvents, settings.watchAccidents, settings.watchStopped],
  );
  const videoNotices: VideoNotice[] = useVideoNotices({
    isOn: settings.notifyNotFoundVideos,
    incidents: followedEvents,
    recordingsOf: incidentRecordings.recordingsOf,
    onAnnounce: announceVideoNotices,
  });
  // The switch of the sidebar opens the drawer (once signed in: the form is under the switch) and closes it.
  const openBusCamerasDrawer = useCallback((): void => setIsBusCamerasOpen(true), []);
  const closeBusCamerasDrawer = useCallback((): void => {
    setIsBusCamerasOpen(false);
    setPlayRequests({});
  }, []);
  // Whether the drawer still has to open by itself with the cameras it had, once there is a session.
  const isDrawerPendingReference = useRef<boolean>(true);
  const changeCameraBuses = useCallback((isOn: boolean): void => {
    isDrawerPendingReference.current = isOn;
    updateSettings({ showCameraBuses: isOn });
    if (!isOn) closeBusCamerasDrawer();
    else if (busCameras.sessionKey) openBusCamerasDrawer();
  }, [updateSettings, openBusCamerasDrawer, closeBusCamerasDrawer, busCameras.sessionKey]);
  const closeOttoUpdate = useCallback((): void => updateSettings({ ottoUpdateSeenAt: Date.now() }), [updateSettings]);
  // The OTTO update announcement, the first time this browser opens the map with it. Not for an operator who is signed in
  // to OTTO: they know it, so it counts as seen, and does not show either when that session ends. The session of the tab
  // is known from the first render, so it never flashes.
  const isSignedInToOtto: boolean = Boolean(busCameras.sessionKey);
  const isOttoUpdateOpen: boolean = !settings.ottoUpdateSeenAt && !isSignedInToOtto;
  useEffect(() => {
    if (isSignedInToOtto && !settings.ottoUpdateSeenAt) closeOttoUpdate();
  }, [isSignedInToOtto, settings.ottoUpdateSeenAt, closeOttoUpdate]);
  // The message about marking incidents that are gone, once per browser. Whoever has not seen the OTTO announcement when
  // the page opens gets it on the next visit, so there are never two messages in a row.
  const [hadSeenOttoUpdate] = useState<boolean>(() => Boolean(settings.ottoUpdateSeenAt));
  const isKeepTrafficUpdatedOpen: boolean = hadSeenOttoUpdate && !settings.keepTrafficUpdatedSeenAt;
  // Its button, and the reminder in "Recientes": unfolds the sign-in form under "Buses OTTO" in the left panel, with the switch on.
  const goToBusCameraSignIn = useCallback((): void => {
    const { collapsedSections, openSwitchOptions } = settingsReference.current;
    setIsSidebarOpen(true);
    updateSettings({
      collapsedSections: collapsedSections.filter((key: string) => key !== "layers"),
      openSwitchOptions: [...openSwitchOptions.filter((key: string) => key !== "cameraBuses"), "cameraBuses"],
    });
    changeCameraBuses(true);
  }, [updateSettings, changeCameraBuses]);
  // "Listo" in that reminder: shows where "Buses OTTO" is, for next time. Nothing happens on a computer without that row,
  // except in local development, where the row of Waze stands in for it.
  const [isPointingToOtto, setIsPointingToOtto] = useState<boolean>(false);
  const pointToBusCameras = useCallback((): void => {
    if (!hasBusCameraAccess && !import.meta.env.DEV) return;
    setIsSidebarOpen(true);
    // On a phone the notifications cover the panel.
    if (isNarrowScreen()) closeRightPanel("alerts");
    updateSettings({ collapsedSections: settingsReference.current.collapsedSections.filter((key: string) => key !== "layers") });
    setIsPointingToOtto(true);
  }, [hasBusCameraAccess, closeRightPanel, updateSettings]);
  // The detail of the incident is a drawer, or a popup of the map with "Detalle en ventana flotante".
  const isDetailDrawerStyle: boolean = settings.detailStyle === "drawer";
  // The detail drawer lists the buses on their way to the incident. Without it the cameras drawer does, so it opens when
  // there are some. Once per incident: an operator who closes it is not interrupted again.
  const hasApproachingBuses: boolean = busCameras.approachingBuses.length > 0;
  const announcedIncidentReference = useRef<LatitudeLongitude | null>(null);
  useEffect(() => {
    if (isDetailDrawerStyle || !hasApproachingBuses || announcedIncidentReference.current === incidentPoint) return;
    announcedIncidentReference.current = incidentPoint;
    openBusCamerasDrawer();
  }, [isDetailDrawerStyle, hasApproachingBuses, incidentPoint, openBusCamerasDrawer]);
  // With nothing to show the drawer stays hidden, and comes back with the next camera.
  const isBusCamerasOpen: boolean = isBusCamerasAllowed && Boolean(busCameras.sessionKey) && (openBusCameras.length > 0 || (!isDetailDrawerStyle && hasApproachingBuses));
  // After a reload with cameras in the drawer, or after turning the switch on, it opens again with them.
  useEffect(() => {
    if (!isDrawerPendingReference.current || !hasBusCameraAccess || !settings.showCameraBuses || !busCameras.sessionKey) return;
    isDrawerPendingReference.current = false;
    if (openBusCameras.length) openBusCamerasDrawer();
    // Only with the first session; later changes have their own handlers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasBusCameraAccess, settings.showCameraBuses, busCameras.sessionKey]);
  // The recording of a camera lasts while the camera is open, and at most an hour (src/busCameras/recordingStore.ts).
  useEffect(() => {
    const deleteRecordings = (): void => {
      deleteOldRecordings(openBusCameras.map((bus: CameraBus) => bus.identifier)).catch((error: unknown) => recordDiagnostic(`borrar grabaciones: ${String(error)}`));
    };
    deleteRecordings();
    const timer: number = window.setInterval(deleteRecordings, RECORDINGS_CLEANUP_MILLISECONDS);
    return () => window.clearInterval(timer);
  }, [openBusCameras]);
  // Stable callbacks for the drawer, which is memoized.
  const closeBusCamera = useCallback(
    (identifier: string): void => updateSettings({ openBusCameras: openBusCameras.filter((bus: CameraBus) => bus.identifier !== identifier) }),
    [openBusCameras, updateSettings],
  );
  const locateCameraBus = useCallback((identifier: string, coordinates: [number, number]): void => {
    setChosenBusIdentifier(identifier);
    setFocusRequest({ coordinates, requestNumber: Date.now(), shouldKeepZoom: false });
  }, []);
  // "Ubicar" in the detail drawer: whatever it shows, back in the middle of the map. A street or a work is framed whole.
  const locateSelection = (): void => {
    if (!selection || !selectionCoordinates) return;
    const bounds: LatitudeLongitude[] | undefined = selection.kind === "place" ? pickedPlace?.streetLines.flat()
      : selection.kind === "work" ? worksByIdentifier.get(selection.identifier)?.lines.flat()
      : selection.kind === "line" ? linesByIdentifier.get(selection.identifier)?.coordinates
      : undefined;
    setFocusRequest({ coordinates: selectionCoordinates, requestNumber: Date.now(), shouldKeepZoom: false, bounds });
  };
  // Two cameras side by side need a wider drawer; one that is already wide keeps its width.
  const changeBusCamerasPerRow = useCallback((camerasPerRow: 1 | 2): void => {
    const width: number = settingsReference.current.busDrawerWidth;
    updateSettings({ busCamerasPerRow: camerasPerRow, busDrawerWidth: camerasPerRow === 2 ? Math.max(width, TWO_CAMERAS_DRAWER_WIDTH) : width });
  }, [updateSettings]);
  const changeReportDrawerWidth = useCallback((width: number): void => updateSettings({ reportDrawerWidth: width }), [updateSettings]);
  const changeBusDrawerWidth = useCallback((width: number): void => updateSettings({ busDrawerWidth: width }), [updateSettings]);

  // A click on the bare map with "Líneas de transporte" on: open the drawer at once, then fill in the routes the
  // IM's GeoServer finds under the click. A newer click wins over a slower older answer.
  const transportRequestNumberReference = useRef<number>(0);
  const handleTransportClick = useCallback((coordinates: LatitudeLongitude, infoUrl: string): void => {
    const requestNumber: number = ++transportRequestNumberReference.current;
    setTransportHit({ coordinates, routes: [], isLoading: true, errorMessage: "" });
    setSelection({ kind: "transport", identifier: "transport" });
    fetchTransportRoutes(infoUrl)
      .then((routes) => {
        if (requestNumber === transportRequestNumberReference.current) setTransportHit({ coordinates, routes, isLoading: false, errorMessage: "" });
      })
      .catch((error: unknown) => {
        if (requestNumber === transportRequestNumberReference.current) {
          setTransportHit({ coordinates, routes: [], isLoading: false, errorMessage: error instanceof Error ? error.message : "sin respuesta" });
        }
      });
  }, []);

  const sharedTrackedEvents: TrackedEvent[] = sharedState.trackedEvents;
  // Reviewing needs a name, because the name is what everybody else sees.
  const handleReview = useCallback((eventIdentifier: string, status: ReviewStatus | null): void => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    // A combined event marks every report of its incident the backend still has, ended ones included, because their
    // review shows on the incident too (otherwise undoing it would bring the old one back).
    const storedIdentifiers: Set<string> = new Set(sharedTrackedEvents.map((trackedEvent: TrackedEvent) => trackedEvent.identifier));
    incidentIdentifiersOf(eventsByIdentifier.get(eventIdentifier), eventIdentifier)
      .filter((identifier: string) => identifier === eventIdentifier || storedIdentifiers.has(identifier))
      .forEach((identifier: string) => sendReview(identifier, status));
  }, [sendReview, eventsByIdentifier, sharedTrackedEvents]);

  // On / Off / "Deshacer" of a controller popup. Like a review it needs a name, which everybody else sees.
  const sendControllerMark = sharedState.sendControllerMark;
  const handleControllerMark = useCallback((controllerIdentifier: string, state: ControllerMarkState | null): void => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    sendControllerMark(controllerIdentifier, state, controllersByIdentifierReference.current.get(controllerIdentifier)?.status);
  }, [sendControllerMark]);
  // A mark belongs to one failure: it goes when the controller is back.
  useOutdatedControllerMarks(controllerStatus, sharedState.controllerMarks, sharedState.resetControllerMarks);
  // Opening a controller without a mark gives it the light blue ring for everyone, like the incidents. It runs once per
  // opening, so removing the mark with the popup open does not bring the ring back.
  const selectedControllerIdentifier: string | null = selection?.kind === "controller" ? selection.identifier : null;
  useEffect(() => {
    if (selectedControllerIdentifier && settings.userName) sendControllerMark(selectedControllerIdentifier, "viewed", controllersByIdentifierReference.current.get(selectedControllerIdentifier)?.status);
  }, [selectedControllerIdentifier, settings.userName, sendControllerMark]);

  // "Retirado" / "Deshacer" of an accident or stopped vehicle: every report of the incident, for everyone.
  const sendSolved = sharedState.sendSolved;
  const handleSolve = useCallback(async (trackedEvent: TrackedEvent, isSolved: boolean): Promise<void> => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    if (await sendSolved(incidentIdentifiersOf(trackedEvent, trackedEvent.identifier), isSolved)) notify(isSolved ? "Marcado como retirado para todos" : "Vuelve a estar activo", true);
  }, [sendSolved, notify]);

  // "Cambiar a accidente" / "Cambiar a vehículo detenido", for everyone (src/waze/incidentKind.ts).
  const sendKind = sharedState.sendKind;
  const handleChangeKind = useCallback(async (trackedEvent: TrackedEvent, kind: PriorityEventKind): Promise<void> => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    const identifiers: string[] = identifiersToChangeKind(incidentIdentifiersOf(trackedEvent, trackedEvent.identifier), sharedTrackedEvents, kind);
    if (await sendKind(identifiers, kind)) notify(`Cambiado a ${incidentKindLabel(kind).toLowerCase()} para todos`, true);
  }, [sendKind, sharedTrackedEvents, notify]);

  // "Reubicar": the operator drags the point of an accident or stopped vehicle to where it really is. The point is
  // saved for everyone (validatedCoordinates), and later reports near it join the same incident (eventGroups.ts).
  const sendRelocation = sharedState.sendRelocation;
  const [relocation, setRelocation] = useState<{ identifier: string; coordinates: LatitudeLongitude } | null>(null);
  const startRelocation = useCallback((identifier: string, coordinates: LatitudeLongitude): void => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    setRelocation({ identifier, coordinates });
  }, []);
  const saveRelocation = useCallback(async (): Promise<void> => {
    if (!relocation) return;
    const isSaved: boolean = await sendRelocation(relocation.identifier, relocation.coordinates);
    if (isSaved) {
      setRelocation(null);
      notify("Ubicación guardada", true);
    }
  }, [relocation, sendRelocation, notify]);
  // Opening anything else ends the relocation.
  useEffect(() => {
    if (relocation && selection?.identifier !== relocation.identifier) setRelocation(null);
  }, [selection, relocation]);
  const resetRelocation = useCallback(async (identifier: string): Promise<void> => {
    if (await sendRelocation(identifier, null)) notify("Vuelve a la ubicación de Waze", true);
  }, [sendRelocation, notify]);

  // Opening an accident or stopped vehicle (on the map, in the drawer or from a toast) tells everyone this
  // user looked at it: useSharedState adds the name to the event's viewers once, and the pin gets a light
  // blue ring until someone marks it "Visto" or "No ubicable". It waits for the event to be in the shared
  // list, so a popup opened before the first poll is still recorded once the list arrives.
  const selectedTrackedEvent: TrackedEvent | undefined =
    selection && (selection.kind === "alert" || selection.kind === "event") ? eventsByIdentifier.get(selection.identifier) : undefined;
  const selectedTrackedEventIdentifier: string | null = selectedTrackedEvent?.identifier ?? null;
  useEffect(() => {
    if (selectedTrackedEventIdentifier && settings.userName) memberIdentifiersOf(selectedTrackedEvent, selectedTrackedEventIdentifier).forEach(sendView);
    // The members of the open group are re-sent when one joins; sendView skips the ones already recorded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedTrackedEventIdentifier, selectedTrackedEvent?.memberIdentifiers?.length, settings.userName, sendView]);

  // Opening any Waze report asks for a fresh feed, so its confirmation count is current.
  const refreshWaze = sharedState.refreshWaze;
  useEffect(() => {
    if (selection && (selection.kind === "alert" || selection.kind === "event")) refreshWaze();
  }, [selection?.kind, selection?.identifier, refreshWaze]);

  const isOnline: boolean = sharedState.connectionState === "online";

  // A camera chosen in the sidebar search: fly there and open its popup. On a phone the sidebar covers
  // the map, so it closes to show the camera.
  const pickCamera = useCallback((camera: CameraFeature): void => {
    setSelection({ kind: "camera", identifier: camera.identifier });
    setFocusRequest({ coordinates: camera.coordinates, requestNumber: Date.now(), shouldKeepZoom: false });
    if (isNarrowScreen()) setIsSidebarOpen(false);
  }, []);

  // A place chosen in the top-bar search (src/components/GlobalSearch.tsx): show its pin and popup and
  // move there. A whole street is framed end to end; a point zooms in like a camera does.
  const pickPlace = useCallback((place: ResolvedPlace): void => {
    setPickedPlace(place);
    setSelection({ kind: "place", identifier: "place" });
    setFocusRequest({ coordinates: place.coordinates, requestNumber: Date.now(), shouldKeepZoom: false, bounds: place.streetLines.flat() });
    if (isNarrowScreen()) setIsSidebarOpen(false);
  }, []);

  // "Avisarme de buses acá" in the right-click popup, and "Quitar punto" in the detail of the point.
  const { add: addPoint, remove: removePoint } = ownPoints;
  const addOwnPoint = useCallback((coordinates: LatitudeLongitude, streetName: string): void => setSelection({ kind: "ownPoint", identifier: addPoint(coordinates, streetName) }), [addPoint]);
  const removeOwnPoint = useCallback((identifier: string): void => {
    removePoint(identifier);
    setSelection(null);
  }, [removePoint]);

  const clearPlace = useCallback((): void => {
    setPickedPlace(null);
    setSelection(null);
  }, []);

  // The five cameras closest to the searched place, within 1 km, for its popup.
  const nearbyCameras: NearbyCamera[] = useMemo(() => {
    if (!pickedPlace) return [];
    return cameras
      .map((camera: CameraFeature): NearbyCamera => ({ camera, distanceMeters: distanceMeters(pickedPlace.coordinates, camera.coordinates) }))
      .filter((nearbyCamera: NearbyCamera) => nearbyCamera.distanceMeters <= 1000)
      .sort((first: NearbyCamera, second: NearbyCamera) => first.distanceMeters - second.distanceMeters)
      .slice(0, 5);
  }, [pickedPlace, cameras]);

  // Opens a work from the "vía pública" drawer: frame the whole affected stretch and show its popup.
  // From the alerts drawer: a traffic-light report opens its corner on the map (nothing happens while it is not
  // placed yet); a down sensor opens its popup.
  const openTrafficLight = useCallback((report: TrafficLightReport): void => {
    const coordinates: LatitudeLongitude | null | undefined = report.place?.coordinates;
    // A report not placed on the map yet has nothing to show; the drawer never opens the sheet.
    if (!coordinates) return;
    setSelection({ kind: "trafficLight", identifier: trafficLightGroupIdentifier(coordinates) });
    setFocusRequest({ coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [closeRightPanel]);
  const openSensor = useCallback((sensor: AcyclicaSensor): void => {
    setSelection({ kind: "sensor", identifier: String(sensor.identifier) });
    setFocusRequest({ coordinates: sensor.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [closeRightPanel]);
  const openController = useCallback((controller: OmniaController): void => {
    setSelection({ kind: "controller", identifier: controller.identifier });
    setFocusRequest({ coordinates: controller.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [closeRightPanel]);
  const alarmedControllers: OmniaController[] = useMemo(
    // Most recently reported first (Omnia's "Tiempo": the latest to go down on top). Ties and unknown times fall
    // back to the alarm start seen by this browser.
    () =>
      controllerStatus.controllers
        .filter((controller: OmniaController) => controller.isAlarm)
        .sort(
          (first: OmniaController, second: OmniaController) =>
            (second.lastReportedAt ?? 0) - (first.lastReportedAt ?? 0) || (second.alarmSince ?? 0) - (first.alarmSince ?? 0),
        ),
    [controllerStatus.controllers],
  );
  const downSensors: AcyclicaSensor[] = useMemo(
    () => sensorStatus.sensors.filter((sensor: AcyclicaSensor) => sensor.isDown && !sensor.isIgnored),
    [sensorStatus.sensors],
  );

  const openWork = useCallback((work: ViaPublicaWork): void => {
    setSelection({ kind: "work", identifier: work.identifier });
    setFocusRequest({ coordinates: work.center, requestNumber: Date.now(), shouldKeepZoom: false, bounds: work.lines.flat() });
    if (isNarrowScreen()) setIsViaPublicaOpen(false);
  }, []);

  // The first name goes into "Recibe" and "Registra" when an event is copied for the incident sheet.
  const operatorFirstName: string = settings.firstName || settings.userName.split(" ")[0] || "";

  // A "vía pública" work within 80 m of a stopped vehicle or a closed street / lane: the vehicle or the closure
  // may belong to it. Accidents, congestions and every other kind of report are skipped: a crash is never a
  // planned event, and a slowdown or a pothole is not explained by a permit.
  const selectedPointsForWork: LatitudeLongitude[] = useMemo(() => {
    if (!selection || !selectionCoordinates) return [];
    if (selection.kind === "event") return eventsByIdentifier.get(selection.identifier)?.kind === "stopped" ? [selectionCoordinates] : [];
    if (selection.kind !== "alert") return [];
    const alert: WazeAlertFeature | undefined = alertsByIdentifier.get(selection.identifier);
    if (!alert) return [];
    const isStoppedVehicle: boolean = alert.priorityKind ? alert.priorityKind === "stopped" : /CAR_STOPPED$/.test(alert.alertSubtype);
    return isStoppedVehicle || wazeAlertKind(alert) === "closure" ? [selectionCoordinates] : [];
  }, [selection, linesByIdentifier, alertsByIdentifier, eventsByIdentifier, selectionCoordinates]);
  // "Publicar en X" adds "Personal policial en el lugar" when Waze has police next to the selected item. The whole
  // feed is checked, before the area filter, so police reports count even where they are not drawn.
  const hasPoliceNearSelection: boolean = useMemo(
    () => isPoliceNearby(sharedState.wazeSnapshot?.alerts ?? [], selectionCoordinates),
    [sharedState.wazeSnapshot, selectionCoordinates],
  );

  const selectedNearbyWork: NearbyWork | null = useMemo(() => {
    if (!selectedPointsForWork.length || !viaPublica.works.length) return null;
    let closest: NearbyWork | null = null;
    // Only works in force right now (dates, daily hours, days of the week) can explain what is happening.
    const moment: Date = new Date(now);
    viaPublica.works.filter((work: ViaPublicaWork) => isWorkInForce(work, moment)).forEach((work: ViaPublicaWork) => {
      work.lines.flat().forEach((workPoint: LatitudeLongitude) => {
        selectedPointsForWork.forEach((selectedPoint: LatitudeLongitude) => {
          const meters: number = distanceMeters(selectedPoint, workPoint);
          if (meters <= 80 && (!closest || meters < closest.distanceMeters)) closest = { work, distanceMeters: meters };
        });
      });
    });
    return closest;
  }, [selectedPointsForWork, viaPublica.works, now]);

  // Operator decisions on traffic-light reports (popup and alerts drawer). Removing closes the corner's popup.
  const { markReports } = trafficLights;
  const markTrafficLights = useCallback((keys: string[], markState: TrafficLightMarkState): void => {
    if (markState === "hidden") setSelection((previous) => (previous?.kind === "trafficLight" ? null : previous));
    void markReports(keys, markState).then((isShared: boolean) => {
      if (!isShared) notify("Guardado solo en este navegador: no se pudo compartir.", false);
    });
  }, [markReports, notify]);

  // "Ya funciona" on a Waze traffic-light fault: kept in the same shared marks as the sheet's reports.
  const removeWazeFaults = useCallback((identifiers: string[]): void => {
    setSelection(null);
    markTrafficLights([...new Set(identifiers)].map(wazeFaultMarkKey), "hidden");
    notify("Ya funciona: quitado del mapa para todos", true);
  }, [markTrafficLights, notify]);
  // Waze's reports without the solved ones, so "Fuentes" does not list them either.
  const unsolvedAlerts: WazeAlertFeature[] = useMemo(() => {
    const solvedKeys: Set<string> = new Set(trafficLights.removedWazeFaultKeys);
    return (sharedState.wazeSnapshot?.alerts ?? []).filter((alert: WazeAlertFeature) => !solvedKeys.has(wazeFaultMarkKey(alert.identifier)));
  }, [sharedState.wazeSnapshot, trafficLights.removedWazeFaultKeys]);

  // The React content of the single map popup, rendered by MapView through a portal.
  // The sheet, Omnia and Waze sides of the traffic-light problem the open popup is about ("Fuentes").
  const selectionTrafficLightSources: TrafficLightSources | null = useMemo(() => {
    if (!selection || !selectionCoordinates) return null;
    const isTrafficLight: boolean =
      selection.kind === "trafficLight" || selection.kind === "controller" || (selection.kind === "alert" && Boolean(alertsByIdentifier.get(selection.identifier) && isWazeTrafficLightFault(alertsByIdentifier.get(selection.identifier)!)));
    return isTrafficLight ? findTrafficLightSources(selectionCoordinates, trafficLights.groups, controllerStatus.controllers, unsolvedAlerts) : null;
  }, [selection, selectionCoordinates, alertsByIdentifier, trafficLights.groups, controllerStatus.controllers, unsolvedAlerts]);
  const openSource = useCallback((nextSelection: MapSelection): void => setSelection(nextSelection), []);
  // The same, for the tags of the drawer's traffic-light and Omnia rows.
  const trafficLightSourcesAt = useCallback(
    (coordinates: LatitudeLongitude): TrafficLightSources => findTrafficLightSources(coordinates, trafficLights.groups, controllerStatus.controllers, unsolvedAlerts),
    [trafficLights.groups, controllerStatus.controllers, unsolvedAlerts],
  );

  // What was opened last stays highlighted in the notifications drawer after its popup closes.
  const [lastOpenedSelection, setLastOpenedSelection] = useState<MapSelection | null>(null);
  useEffect(() => {
    if (selection) setLastOpenedSelection(selection);
  }, [selection]);

  // The list of buses in the detail drawer, and for an accident or stopped vehicle what the buses recorded of it. A
  // popup of the map would jump with every update of the buses.
  const selectedOwnPointEvent: TrackedEvent | undefined = selection?.kind === "ownPoint" ? ownPoints.events.find((event: TrackedEvent) => event.identifier === selection.identifier) : undefined;
  const selectedIncident: TrackedEvent | undefined = isIncidentSelected && selection ? eventsByIdentifier.get(selection.identifier) : selectedOwnPointEvent;
  // The list of recordings is folded or not as the operator left it, except for the incident of a notice just opened.
  const [unfoldedIncidentIdentifier, setUnfoldedIncidentIdentifier] = useState<string | null>(null);
  const isRecordingListOpen: boolean = settings.showsRecordingList || (selectedIncident !== undefined && selectedIncident.identifier === unfoldedIncidentIdentifier);
  const changeRecordingListOpen = useCallback((isOpen: boolean): void => {
    setUnfoldedIncidentIdentifier(null);
    updateSettings({ showsRecordingList: isOpen });
  }, [updateSettings]);
  const detailBusList: ReactNode = useMemo(
    () => (isDetailDrawerStyle ? (
      <>
        <ApproachingBusList key={selection?.identifier} isFoldable busCameras={busCameras} chosenIdentifier={chosenBusIdentifier} onLocate={locateCameraBus} />
        {selectedIncident && <IncidentRecordings key={selectedIncident.identifier} incident={selectedIncident} recordings={incidentRecordings} map={map} isOpen={isRecordingListOpen} onChangeOpen={changeRecordingListOpen} />}
      </>
    ) : null),
    [isDetailDrawerStyle, selection?.identifier, busCameras, chosenBusIdentifier, locateCameraBus, selectedIncident, incidentRecordings, map, isRecordingListOpen, changeRecordingListOpen],
  );
  // The shared "Reporte de tránsito" document, read while it or an incident is open: both show and change the "Afectación".
  const dayReport = useDayReport(isCommunicationOpen || selectedIncident !== undefined, settings.userName, notify);
  const reportEdits = dayReport.report?.edits;
  const changeReportRow = dayReport.changeRow;
  const reportEditing: ReportEditing = useMemo(() => ({ edits: reportEdits ?? {}, isLoaded: reportEdits !== undefined, changeRow: changeReportRow }), [reportEdits, changeReportRow]);
  // One marked "Retirado" is off the map's list, but Waze may still have it: its rows stay as they were.
  const retiredAlert: WazeAlertFeature | undefined = useMemo(() => {
    const trackedEvent: TrackedEvent | undefined = selection ? eventsByIdentifier.get(selection.identifier) : undefined;
    const alert: WazeAlertFeature | undefined = trackedEvent?.solvedAt ? sharedState.wazeSnapshot?.alerts.find(({ identifier }: WazeAlertFeature) => identifier === selection?.identifier) : undefined;
    return alert && withAlertKind(alert, trackedEvent?.wazeKind && trackedEvent.kind);
  }, [selection, eventsByIdentifier, sharedState.wazeSnapshot]);
  const popupContent: ReactNode = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "alert" || selection.kind === "event") {
      return (
        <AlertPopup
          alert={alertsByIdentifier.get(selection.identifier) ?? retiredAlert}
          trackedEvent={eventsByIdentifier.get(selection.identifier)}
          isOnline={isOnline}
          onReview={handleReview}
          onSolve={(trackedEvent: TrackedEvent, isSolved: boolean) => void handleSolve(trackedEvent, isSolved)}
          onChangeKind={(trackedEvent: TrackedEvent, kind: PriorityEventKind) => void handleChangeKind(trackedEvent, kind)}
          relocation={relocation}
          onStartRelocation={startRelocation}
          onSaveRelocation={() => void saveRelocation()}
          onCancelRelocation={() => setRelocation(null)}
          onResetRelocation={(identifier: string) => void resetRelocation(identifier)}
          operatorFirstName={operatorFirstName}
          onNotify={notify}
          nearbyWork={selectedNearbyWork}
          onOpenWork={openWork}
          wazeFetchedAt={wazeSnapshot?.fetchedAt ?? null}
          hasPoliceNearby={hasPoliceNearSelection}
          trafficLightSources={selectionTrafficLightSources}
          onOpenSource={openSource}
          onRemoveWazeFaults={removeWazeFaults}
          busList={detailBusList}
          reportEditing={reportEditing}
        />
      );
    }
    if (selection.kind === "line") return <LinePopup line={linesByIdentifier.get(selection.identifier)} operatorFirstName={operatorFirstName} onNotify={notify} hasPoliceNearby={hasPoliceNearSelection} />;
    if (selection.kind === "work") return <WorkPopup work={worksByIdentifier.get(selection.identifier)} onNotify={notify} hasPoliceNearby={hasPoliceNearSelection} />;
    if (selection.kind === "trafficLight") return <TrafficLightPopup busList={detailBusList} group={trafficLightGroupsByIdentifier.get(selection.identifier)} onMark={markTrafficLights} onNotify={notify} hasPoliceNearby={hasPoliceNearSelection} trafficLightSources={selectionTrafficLightSources} onOpenSource={openSource} />;
    if (selection.kind === "sensor") return <SensorPopup sensor={sensorsByIdentifier.get(selection.identifier)} now={now} onCopied={notify} />;
    if (selection.kind === "controller") {
      const controller: OmniaController | undefined = controllersByIdentifier.get(selection.identifier);
      return <ControllerPopup busList={detailBusList} controller={controller} mark={sharedState.controllerMarks[selection.identifier]} pastMarks={sharedState.controllerMarkHistory[selection.identifier]} isOnline={isOnline} onMark={handleControllerMark} now={now} onCopied={notify} trafficLightSources={selectionTrafficLightSources} onOpenSource={openSource} serviceDirectory={serviceDirectory} />;
    }
    if (selection.kind === "transport") return <TransportPopup hit={transportHit} />;
    if (selection.kind === "place") return <PlacePopup place={pickedPlace} nearbyCameras={nearbyCameras} onPickCamera={pickCamera} onClear={clearPlace} />;
    if (selection.kind === "ownPoint") {
      const notice: string = !settings.showCameraBuses ? "Prendé “Buses OTTO” en el panel izquierdo para que este punto avise y grabe." : !busCameras.sessionKey ? "Hace falta una sesión en “Buses OTTO” para que este punto avise y grabe." : "";
      return <OwnPointPopup point={ownPoints.points.find((point: OwnPoint) => point.identifier === selection.identifier)} notice={notice} busList={detailBusList} onRemove={removeOwnPoint} />;
    }
    return <CameraPopup camera={camerasByIdentifier.get(selection.identifier)} onCopied={notify} />;
    // `now` keeps "hace X min" inside the popup current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, transportHit, alertsByIdentifier, retiredAlert, eventsByIdentifier, linesByIdentifier, camerasByIdentifier, isOnline, handleReview, handleSolve, handleChangeKind, notify, now, pickedPlace, nearbyCameras, pickCamera, clearPlace, worksByIdentifier, operatorFirstName, selectedNearbyWork, openWork, sensorsByIdentifier, controllersByIdentifier, sharedState.controllerMarks, sharedState.controllerMarkHistory, handleControllerMark, hasPoliceNearSelection, wazeSnapshot, trafficLightGroupsByIdentifier, markTrafficLights, relocation, startRelocation, saveRelocation, resetRelocation, selectionTrafficLightSources, openSource, removeWazeFaults, detailBusList, ownPoints.points, removeOwnPoint, settings.showCameraBuses, busCameras.sessionKey, reportEditing]);

  // Opens an event from the drawer or a toast: pan there at the current zoom and show its popup with the review buttons.
  const openEvent = useCallback((eventIdentifier: string): void => {
    const trackedEvent: TrackedEvent | undefined = eventsByIdentifier.get(eventIdentifier);
    if (!trackedEvent) return;
    // A report hidden inside a combined event opens the combined event.
    setSelection({ kind: alertsByIdentifier.has(trackedEvent.identifier) ? "alert" : "event", identifier: trackedEvent.identifier });
    setFocusRequest({ coordinates: trackedEvent.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [eventsByIdentifier, alertsByIdentifier, closeRightPanel]);

  // A notice opens both the incident, the controller or the operator's point, and the camera of its bus.
  const openBusNotice = useCallback((notice: BusNotice): void => {
    if (isOwnPoint(notice.incident.identifier)) {
      setSelection({ kind: "ownPoint", identifier: notice.incident.identifier });
      setFocusRequest({ coordinates: notice.incident.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
      if (isNarrowScreen()) closeRightPanel("alerts");
    } else if (isDownController(notice.incident.identifier)) {
      const controller: OmniaController | undefined = controllersByIdentifier.get(controllerIdentifierOf(notice.incident.identifier));
      if (controller) openController(controller);
    } else openEvent(notice.incident.identifier);
    const bus: CameraBus | undefined = busCameras.buses.find((candidate: CameraBus) => candidate.identifier === notice.busIdentifier);
    if (bus) openBusCamera({ identifier: bus.identifier, label: bus.label, channelCount: bus.channelCount });
  }, [openEvent, openController, controllersByIdentifier, closeRightPanel, busCameras.buses, openBusCamera]);

  // The notice of a video opens the incident with its recordings in view.
  const openVideoNotice = useCallback((notice: VideoNotice): void => {
    openEvent(notice.incident.identifier);
    setUnfoldedIncidentIdentifier(notice.incident.identifier);
  }, [openEvent]);

  // The queue may have a new identifier in Waze since its pop-up appeared; the notice of the list has the current one.
  const openSlowTraffic = useCallback((notice: SlowTrafficNotice): void => {
    const current: SlowTrafficNotice = slowTrafficNotices.find((candidate: SlowTrafficNotice) => candidate.key === notice.key) ?? notice;
    setSelection(current.selection);
    setFocusRequest({ coordinates: current.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [slowTrafficNotices, closeRightPanel]);

  // What the top-bar search finds under "Servicios" (src/components/GlobalSearch.tsx): every Omnia controller (any
  // status), Omnia camera, Acyclica sensor, traffic-light corner of the sheet, vía pública work and the Waze reports
  // that are not accidents or stopped vehicles (those are already under "Eventos"). Picking one opens its popup.
  const searchServiceItems: SearchServiceItem[] = useMemo(() => {
    const items: SearchServiceItem[] = [];
    controllerStatus.controllers.forEach((controller: OmniaController) =>
      items.push({
        key: `controller:${controller.identifier}`,
        sourceLabel: "Omnia",
        iconName: "traffic-light",
        color: controller.isAlarm ? controllerStatusTextColor(controller.status) : "#16a34a",
        title: `Controlador ${controller.shortNumber}`,
        subtitle: `${controller.intersection} · ${controller.status}`,
        searchText: `${controller.identifier} ${controller.shortNumber} ${controller.intersection} ${controller.status} controlador omnia`,
        selection: { kind: "controller", identifier: controller.identifier },
        coordinates: controller.coordinates,
      }),
    );
    sensorStatus.sensors.forEach((sensor: AcyclicaSensor) =>
      items.push({
        key: `sensor:${sensor.identifier}`,
        sourceLabel: "Acyclica",
        iconName: "radio",
        color: sensor.isDown && !sensor.isIgnored ? "#db2424" : "#16a34a",
        title: sensor.name,
        subtitle: sensor.isIgnored ? "Fuera de servicio" : sensor.isDown ? "Caído" : "Reporta",
        searchText: `${sensor.identifier} sensor acyclica`,
        selection: { kind: "sensor", identifier: String(sensor.identifier) },
        coordinates: sensor.coordinates,
      }),
    );
    trafficLights.groups.forEach((group: TrafficLightGroup) =>
      items.push({
        key: `trafficLight:${group.identifier}`,
        sourceLabel: "Semáforos",
        iconName: "traffic-light",
        color: group.statusKind === "resolved" ? "#16a34a" : "#db2424",
        title: group.place.label || group.reports[0]?.locationText || "Reporte de semáforo",
        subtitle: [...new Set(group.reports.map((report: TrafficLightReport) => report.reason).filter(Boolean))].join(", "),
        searchText: group.reports.map((report: TrafficLightReport) => `${report.locationText} ${report.reason} ${report.status}`).join(" ") + " semaforo",
        selection: { kind: "trafficLight", identifier: group.identifier },
        coordinates: group.coordinates,
      }),
    );
    viaPublica.works.forEach((work: ViaPublicaWork) =>
      items.push({
        key: `work:${work.identifier}`,
        sourceLabel: "Vía pública",
        iconName: "construction",
        color: "#c2410c",
        title: work.streets,
        subtitle: [work.kindLabel, work.stateLabel].filter(Boolean).join(" · "),
        searchText: `${work.kindLabel} ${work.reasonLabel} ${work.description} ${work.requestNumber} ${work.companyName}`,
        selection: { kind: "work", identifier: work.identifier },
        coordinates: work.center,
      }),
    );
    (wazeSnapshot?.alerts ?? [])
      .filter((alert: WazeAlertFeature) => !alert.priorityKind)
      .forEach((alert: WazeAlertFeature) =>
        items.push({
          key: `alert:${alert.identifier}`,
          sourceLabel: "Waze",
          iconName: "triangle-alert",
          color: alert.color,
          title: describeEvent(alert),
          subtitle: alert.publishedAt ? formatClockTime(alert.publishedAt) : "",
          searchText: `${alert.label} ${alert.street} ${alert.city} ${alert.description} waze`,
          selection: { kind: "alert", identifier: alert.identifier },
          coordinates: alert.coordinates,
        }),
      );
    return items;
  }, [controllerStatus.controllers, sensorStatus.sensors, trafficLights.groups, viaPublica.works, wazeSnapshot]);
  // Something picked in the top-bar search whose layer is off gets its layer turned on, so it shows on the map
  // (and stays) instead of only as a popup over nothing. Controllers out of "On" always show, so only an "On" one
  // turns on "Controladores Omnia".
  const turnOnLayerFor = useCallback((selectionToShow: MapSelection): void => {
    const current = settingsReference.current;
    const kind: MapSelection["kind"] = selectionToShow.kind;
    if ((kind === "alert" || kind === "event" || kind === "line") && !current.showWaze) updateSettings({ showWaze: true });
    else if (kind === "camera" && !current.showCameras) updateSettings({ showCameras: true });
    else if (kind === "sensor" && !current.showSensors) updateSettings({ showSensors: true });
    else if (kind === "trafficLight" && !current.showTrafficLights) updateSettings({ showTrafficLights: true });
    else if (kind === "work" && !current.showViaPublica) updateSettings({ showViaPublica: true });
    else if (kind === "controller" && !current.watchControllers && !controllersByIdentifier.get(selectionToShow.identifier)?.isAlarm) updateSettings({ watchControllers: true });
  }, [updateSettings, controllersByIdentifier]);

  const openServiceItem = useCallback((item: SearchServiceItem): void => {
    turnOnLayerFor(item.selection);
    setSelection(item.selection);
    setFocusRequest({ coordinates: item.coordinates, requestNumber: Date.now(), shouldKeepZoom: false });
  }, [turnOnLayerFor]);

  // The "Vía pública" switch in the sidebar: turning it on shows the layer and opens its drawer with the
  // options; turning it off hides the layer and closes the drawer if it was open.
  const setViaPublicaLayer = useCallback((isChecked: boolean): void => {
    updateSettings({ showViaPublica: isChecked });
    setIsViaPublicaOpen(isChecked);
  }, [updateSettings]);

  // The extension can only change with a page reload, so this is read once.
  const [isConnectorOutdated] = useState<boolean>(() => connectorState() === "outdated");
  const openConnectorSection = useCallback((): void => {
    setIsSidebarOpen(true);
    updateSettings({ collapsedSections: settingsReference.current.collapsedSections.filter((key: string) => key !== "connector") });
  }, [updateSettings]);

  // Unread = active, followed events this browser has not seen in the drawer yet.
  const seenIdentifiers: Set<string> = useMemo(() => new Set(settings.seenEventIdentifiers), [settings.seenEventIdentifiers]);
  const unreadIdentifiers: Set<string> = useMemo(
    () =>
      new Set(
        trackedEvents
          // An incident is unread only while none of its reports was seen, ended ones included, so one more adds nothing.
          // One that someone already marked "Visto" or "No ubicable" needs nobody else's attention.
          .filter((trackedEvent: TrackedEvent) => trackedEvent.isActive && !trackedEvent.review && !incidentIdentifiersOf(trackedEvent, trackedEvent.identifier).some((identifier: string) => seenIdentifiers.has(identifier)))
          .filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped))
          .map((trackedEvent: TrackedEvent) => trackedEvent.identifier),
      ),
    [trackedEvents, seenIdentifiers, settings.watchAccidents, settings.watchStopped],
  );

  // Whatever was in the drawer counts as read when it closes, not while it is open, so the events that arrive while
  // the operator is looking at it stay highlighted. The ones that ended stay
  // read while the backend still has them, so a re-sent report is not unread again.
  const wasAlertsDrawerOpenReference = useRef<boolean>(false);
  useEffect(() => {
    const justClosed: boolean = wasAlertsDrawerOpenReference.current && !isAlertsDrawerOpen;
    wasAlertsDrawerOpenReference.current = isAlertsDrawerOpen;
    if (!justClosed || unreadIdentifiers.size === 0) return;
    const stillStored: string[] = sharedTrackedEvents.map((trackedEvent: TrackedEvent) => trackedEvent.identifier).filter((identifier: string) => seenIdentifiers.has(identifier));
    updateSettings({ seenEventIdentifiers: [...new Set([...stillStored, ...trackedEvents.flatMap((trackedEvent: TrackedEvent) => incidentIdentifiersOf(trackedEvent, trackedEvent.identifier))])] });
  }, [isAlertsDrawerOpen, unreadIdentifiers, trackedEvents, updateSettings, sharedTrackedEvents, seenIdentifiers]);
  // A report that joins an incident already read is read too, so it stays read when the earlier reports are gone.
  useEffect(() => {
    const joined: string[] = trackedEvents
      .map((trackedEvent: TrackedEvent) => incidentIdentifiersOf(trackedEvent, trackedEvent.identifier))
      .filter((identifiers: string[]) => identifiers.some((identifier: string) => seenIdentifiers.has(identifier)))
      .flat()
      .filter((identifier: string) => !seenIdentifiers.has(identifier));
    if (joined.length) updateSettings({ seenEventIdentifiers: [...seenIdentifiers, ...joined] });
  }, [trackedEvents, seenIdentifiers, updateSettings]);

  // Opening the drawer tucks the toasts to the right (CSS) and then drops them: they are in the drawer now.
  // Confirmations and the update notices stay.
  useEffect(() => {
    if (!isAlertsDrawerOpen) return undefined;
    const timer: number = window.setTimeout(() => setToasts((previous: Toast[]) => previous.filter((item: Toast) => item.isFeedback)), 450);
    return () => window.clearTimeout(timer);
  }, [isAlertsDrawerOpen]);

  const enableBrowserNotifications = async (): Promise<void> => {
    const permission: NotificationPermission = "Notification" in window ? await Notification.requestPermission() : "denied";
    updateSettings({ browserNotifications: permission === "granted" });
    if (permission !== "granted") notify("El navegador no permitió los avisos", false);
  };

  // A camera pin was clicked: copy its web address when its description has one (Antel TV cameras), otherwise its
  // name, for the video system (the hover card shows the rest).
  const copyCameraName = useCallback(async (camera: CameraFeature): Promise<void> => {
    const textToCopy: string = findCameraLink(camera) || camera.name;
    const isCopied: boolean = await copyPlainText(textToCopy);
    notify(isCopied ? `Copiado: ${textToCopy}` : "No se pudo copiar", isCopied);
  }, [notify]);

  const saveOperatorName = (name: OperatorName): void => {
    updateSettings({ firstName: name.firstName, lastName: name.lastName, userName: `${name.firstName} ${name.lastName}` });
    setIsNameDialogOpen(false);
  };

  const sensorLoadStatus: LoadStatus = sensorStatus.errorMessage
    ? { message: friendlyLoadError(sensorStatus.errorMessage), detail: sensorStatus.errorMessage, isError: true }
    : sensorStatus.loadedAt
      ? { message: `${sensorStatus.sensors.length} en Montevideo · ${sensorStatus.downCount ? `${sensorStatus.downCount} caído${sensorStatus.downCount === 1 ? "" : "s"}` : "todos funcionando"} · ${formatClockTime(sensorStatus.loadedAt)}`, isError: false }
      : { message: "Cargando…", isError: false };

  const controllerLoadStatus: LoadStatus = controllerStatus.errorMessage
    ? { message: friendlyLoadError(controllerStatus.errorMessage), detail: controllerStatus.errorMessage, isError: true }
    : controllerStatus.loadedAt
      ? { message: `${controllerStatus.controllers.length} controladores · ${controllerStatus.alarmCount ? `${controllerStatus.alarmCount} fuera de On` : "todos en On"} · ${formatClockTime(controllerStatus.loadedAt)}`, isError: false }
      : { message: "Cargando…", isError: false };
  const trafficLightOpenCount: number = trafficLights.groups.filter((group: TrafficLightGroup) => group.statusKind !== "resolved").length;
  const trafficLightLoadStatus: LoadStatus = trafficLights.errorMessage
    ? { message: friendlyLoadError(trafficLights.errorMessage), detail: trafficLights.errorMessage, isError: true }
    : trafficLights.loadedAt
      ? { message: `${trafficLightOpenCount} esquina${trafficLightOpenCount === 1 ? "" : "s"} con reportes abiertos · ${formatClockTime(trafficLights.loadedAt)}`, isError: false }
      : { message: "Cargando…", isError: false };

  const wazeStatus: LoadStatus = wazeSnapshot
    ? wazeSnapshot.errorMessage
      ? { message: friendlyLoadError(wazeSnapshot.errorMessage), detail: wazeSnapshot.errorMessage, isError: true }
      : { message: `${wazeSnapshot.alerts.length} alertas · ${formatClockTime(wazeSnapshot.fetchedAt)}`, isError: false }
    : { message: isOnline ? "Cargando…" : "esperando al servidor", isError: sharedState.connectionState === "offline" };

  // `drawer-wide` widens the right drawer for the travel-times table (theme.css moves the map edge with it).
  const isDetailOpen: boolean = isDetailDrawerStyle && Boolean(selection && selectionCoordinates);
  // The drawers of a fixed width that are open, the one opened first first.
  const fixedDrawersReference = useRef<string[]>([]);
  // Makes room for the map when another drawer opens beside the bus cameras or the report. It runs when a drawer opens or
  // changes width, not when the operator opens the left panel, which stays open then.
  useEffect(() => {
    const closeFixedDrawer: Record<string, () => void> = {
      right: () => setRightPanel(null),
      omnia: () => setIsOmniaDrawerOpen(false),
      via: () => setIsViaPublicaOpen(false),
      detail: () => setSelection(null),
    };
    const openFixedDrawers: string[] = [rightPanel ? "right" : "", isOmniaDrawerOpen ? "omnia" : "", isViaPublicaOpen ? "via" : "", isDetailOpen ? "detail" : ""].filter(Boolean);
    const remembered: string[] = fixedDrawersReference.current.filter((name: string) => openFixedDrawers.includes(name));
    fixedDrawersReference.current = [...remembered, ...openFixedDrawers.filter((name: string) => !remembered.includes(name))];
    if ((!isBusCamerasOpen && !isCommunicationOpen) || isNarrowScreen()) return;
    const openPanels: HTMLElement[] = [...document.querySelectorAll<HTMLElement>(".app-shell .side-panel:not(.is-hidden)")];
    const takenWidth: number = openPanels.reduce((total: number, panel: HTMLElement) => total + panel.offsetWidth, 0);
    if (window.innerWidth - takenWidth < MINIMUM_MAP_WIDTH) setIsSidebarOpen(false);
    // The cameras come first, then the report, then the rest: without room for all, the fixed drawer that was opened
    // first closes. This runs again after it, in case one more has to.
    const sidebarWidth: number = document.querySelector<HTMLElement>(".app-shell .side-panel.left:not(.is-hidden)")?.offsetWidth ?? 0;
    if (isCommunicationOpen && window.innerWidth - (takenWidth - sidebarWidth) < MINIMUM_MAP_STRIP) closeFixedDrawer[fixedDrawersReference.current[0]]?.();
  }, [isBusCamerasOpen, isCommunicationOpen, rightPanel, isDetailOpen, isOmniaDrawerOpen, isViaPublicaOpen, settings.busDrawerWidth, settings.reportDrawerWidth]);
  const shellClasses: string = ["app-shell", isSidebarOpen ? "has-sidebar" : "", rightPanel ? "has-drawer" : "", isBusCamerasOpen ? "has-bus-cameras" : "", isOmniaDrawerOpen && controllerStatus.loadedAt ? "has-omnia" : "", hasConnector && isViaPublicaOpen ? "has-via" : "", isCommunicationOpen ? "has-report" : "", isTravelTimesOpen || isPlanCheckOpen ? "drawer-wide" : "", isDetailOpen ? "has-detail" : ""].join(" ");

  return (
    <div className={shellClasses} style={{ ["--bus-drawer-width" as string]: `${settings.busDrawerWidth}px`, ["--report-drawer-width" as string]: `${settings.reportDrawerWidth}px` }}>
      <TopBar
        cameras={cameras}
        trackedEvents={trackedEvents}
        onOpenEvent={(eventIdentifier: string) => {
          turnOnLayerFor({ kind: "event", identifier: eventIdentifier });
          openEvent(eventIdentifier);
        }}
        serviceItems={searchServiceItems}
        onOpenServiceItem={openServiceItem}
        onPickCamera={(camera: CameraFeature) => {
          turnOnLayerFor({ kind: "camera", identifier: camera.identifier });
          pickCamera(camera);
        }}
        onPickPlace={pickPlace}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen((previous: boolean) => !previous)}
        isAlertsDrawerOpen={isAlertsDrawerOpen}
        unreadCount={unreadIdentifiers.size}
        onToggleAlerts={() => toggleRightPanel("alerts")}
        omniaAlarmCount={controllerStatus.loadedAt ? alarmedControllers.length : null}
        isOmniaDrawerOpen={isOmniaDrawerOpen}
        onToggleOmnia={() => setIsOmniaDrawerOpen((previous: boolean) => !previous)}
        userName={settings.firstName || firstNameOf(settings.userName)}
        onEditName={() => setIsNameDialogOpen(true)}
        onOpenVersionChanges={() => setIsVersionChangesOpen(true)}
      />

      {/* Everything under the top bar. Panels, drawers and toasts are positioned inside this box. */}
      <div className="app-body">
      <MapView
        wazeSnapshot={wazeSnapshot}
        endedIncidents={markedGoneIncidents}
        trackedEvents={trackedEvents}
        cameras={cameras}
        pickedPlace={pickedPlace}
        ownPoints={ownPoints.points}
        canAddOwnPoint={hasBusCameraAccess}
        onAddOwnPoint={addOwnPoint}
        onNotify={notify}
        viaPublicaWorks={mapWorks}
        sensors={sensorStatus.sensors}
        showSensors={settings.showSensors}
        keepDownSensors={settings.keepDownSensors}
        controllers={controllerStatus.controllers}
        controllerMarks={sharedState.controllerMarks}
        showAllControllers={settings.watchControllers}
        relocation={relocation}
        onRelocationMove={(coordinates: LatitudeLongitude) => setRelocation((previous) => (previous ? { ...previous, coordinates } : previous))}
        keepDownControllers={settings.keepDownControllers}
        uteZones={coveredUteZones}
        showUte={settings.showUte}
        showTransportLines={settings.showTransportLines && canUseTransportLines}
        onTransportClick={handleTransportClick}
        trafficLightGroups={settings.showTrafficLights ? trafficLights.groups : []}
        onCameraClick={(camera: CameraFeature) => void copyCameraName(camera)}
        showCameras={settings.showCameras}
        hideCamerasWhenFarthest={settings.hideCamerasWhenFarthest}
        showWaze={settings.showWaze}
        baseMapName={settings.baseMapName}
        initialView={settings.mapView}
        selection={isDetailDrawerStyle ? null : selection}
        selectionCoordinates={selectionCoordinates}
        popupContent={isDetailDrawerStyle ? null : popupContent}
        highlightCoordinates={isDetailOpen ? selectionCoordinates : null}
        focusRequest={focusRequest}
        onSelect={setSelection}
        onViewChange={persistMapView}
        onMapReady={setMap}
      />

      <aside className={`side-panel right detail-panel ${isDetailOpen ? "" : "is-hidden"}`} aria-label="Detalle" aria-hidden={!isDetailOpen}>
        <header className="panel-header">
          <div className="grow">
            <h2 className="split-title">Detalle</h2>
          </div>
          <button className="text-link detail-locate" onClick={locateSelection} title="Ver en el mapa">
            <Icon name="locate-fixed" size={15} />
            Ubicar
          </button>
          <button className="icon-button" onClick={() => setSelection(null)} title="Cerrar" aria-label="Cerrar detalle" style={{ color: "inherit" }}>
            <Icon name="x" size={20} />
          </button>
        </header>
        {/* Keyed by the selection, so another item starts scrolled to the top. */}
        <div key={selection ? `${selection.kind}:${selection.identifier}` : ""} className="panel-scroll">
          {isDetailDrawerStyle ? popupContent : null}
        </div>
      </aside>

      <Sidebar
        onEnableBrowserNotifications={() => void enableBrowserNotifications()}
        isOpen={isSidebarOpen}
        settings={settings}
        updateSettings={updateSettings}
        cameraCount={cameras.length}
        wazeAlertCount={wazeSnapshot?.alerts.length ?? 0}
        cameraStatus={cameraStatus}
        wazeStatus={wazeStatus}
        sensorStatus={sensorLoadStatus}
        sensorDownCount={sensorStatus.downCount}
        uteRedCount={coveredUteRedCount}
        canUseTransportLines={canUseTransportLines}
        uteUpdatedAtText={uteStatus.updatedAtText}
        uteError={uteStatus.errorMessage}
        controllerStatus={controllerLoadStatus}
        controllerAlarmCount={controllerStatus.alarmCount}
        trafficLightStatus={trafficLightLoadStatus}
        trafficLightOpenCount={trafficLightOpenCount}
        unplacedTrafficLightReports={trafficLights.unplaced}
        busSession={busSession}
        busCameras={busCameras}
        hasBusCameraAccess={hasBusCameraAccess}
        onChangeCameraBuses={changeCameraBuses}
        onSignedInToBusCameras={openBusCamerasDrawer}
        isTravelTimesOpen={isTravelTimesOpen}
        onToggleTravelTimes={() => toggleRightPanel("travelTimes")}
        isCommunicationOpen={isCommunicationOpen}
        onToggleCommunication={toggleCommunication}
        isPlanCheckOpen={isPlanCheckOpen}
        onTogglePlanCheck={() => toggleRightPanel("planCheck")}
        viaPublicaCount={viaPublica.works.length}
        onSetViaPublicaLayer={setViaPublicaLayer}
        onClose={() => setIsSidebarOpen(false)}
        onNotify={notify}
      />

      <AlertsDrawer
        isOpen={isAlertsDrawerOpen}
        trackedEvents={trackedEvents}
        unreadIdentifiers={unreadIdentifiers}
        connectionState={sharedState.connectionState}
        onlineUserNames={sharedState.onlineUserNames}
        settings={settings}
        updateSettings={updateSettings}
        onClose={() => closeRightPanel("alerts")}
        onOpenEvent={(trackedEvent: TrackedEvent) => openEvent(trackedEvent.identifier)}
        now={now}
        trafficLightReports={trafficLights.recentOpenReports}
        isLookingUpTrafficLightPlaces={trafficLights.isLookingUpPlaces}
        onOpenTrafficLight={openTrafficLight}
        // "Mostrar quitados" brings back the sheet's reports and the Waze faults removed from the map alike.
        removedTrafficLightKeys={[...trafficLights.removedKeys, ...trafficLights.removedWazeFaultKeys]}
        onMarkTrafficLights={markTrafficLights}
        downSensors={downSensors}
        onOpenSensor={openSensor}
        // Under the same condition as their notices (handleControllerChanges).
        downControllers={settings.watchControllers || settings.keepDownControllers ? alarmedControllers : NO_CONTROLLERS}
        busesByIncident={incidentApproaches.busesByIncident}
        busNotices={busNotices}
        onOpenBusNotice={openBusNotice}
        videoNotices={videoNotices}
        onOpenVideoNotice={openVideoNotice}
        slowTrafficNotices={slowTrafficNotices}
        onOpenSlowTraffic={openSlowTraffic}
        isSignedInToOtto={isSignedInToOtto}
        onOpenOttoReminder={() => (hasBusCameraAccess ? goToBusCameraSignIn() : notify("“Buses OTTO” solo aparece en las computadoras que llegan al servidor de OTTO.", false))}
        onClearOttoReminder={pointToBusCameras}
        controllerMarks={sharedState.controllerMarks}
        onOpenController={openController}
        trafficLightSourcesAt={trafficLightSourcesAt}
        lastOpened={lastOpenedSelection}
        clearedRecents={clearedRecents}
      />

      <OmniaDrawer
        isOpen={isOmniaDrawerOpen && controllerStatus.loadedAt !== null}
        controllers={alarmedControllers}
        controllerMarks={sharedState.controllerMarks}
        now={now}
        lastOpened={lastOpenedSelection}
        trafficLightSourcesAt={trafficLightSourcesAt}
        onOpenController={(controller: OmniaController) => {
          openController(controller);
          if (isNarrowScreen()) setIsOmniaDrawerOpen(false);
        }}
        onClose={() => setIsOmniaDrawerOpen(false)}
      />

      <TravelTimesDrawer isOpen={isTravelTimesOpen} userName={settings.userName} onClose={() => closeRightPanel("travelTimes")} onNotify={notify} />
      <CommunicationDrawer
        isOpen={isCommunicationOpen}
        width={settings.reportDrawerWidth}
        onChangeWidth={changeReportDrawerWidth}
        dayReport={dayReport}
        controllers={controllerStatus.controllers}
        controllerMarks={sharedState.controllerMarks}
        controllerMarkHistory={sharedState.controllerMarkHistory}
        trafficLightGroups={trafficLights.groups}
        incidentEnds={incidentEnds}
        jams={wazeSnapshot?.lines ?? NO_LINES}
        onClose={() => setIsCommunicationOpen(false)}
        onNotify={notify}
      />
      <PlanCheckDrawer isOpen={isPlanCheckOpen} operatorName={operatorFirstName} controllers={controllerStatus.controllers} onClose={() => closeRightPanel("planCheck")} onNotify={notify} />

      <BusCamerasDrawer
        isOpen={isBusCamerasOpen}
        busCameras={busCameras}
        openCameras={openBusCameras}
        chosenIdentifier={chosenBusIdentifier}
        showsApproachingBuses={!isDetailDrawerStyle}
        playRequests={playRequests}
        onCloseCamera={closeBusCamera}
        onLocate={locateCameraBus}
        camerasPerRow={settings.busCamerasPerRow}
        onChangeCamerasPerRow={changeBusCamerasPerRow}
        width={settings.busDrawerWidth}
        onChangeWidth={changeBusDrawerWidth}
        onClose={closeBusCamerasDrawer}
        nearIncidentIdentifiers={nearIncidentIdentifiers}
        arrivingIdentifiers={arrivingIdentifiers}
        map={map}
      />

      <ViaPublicaDrawer
        isOpen={hasConnector && isViaPublicaOpen}
        settings={settings}
        updateSettings={updateSettings}
        data={viaPublica}
        onOpenWork={openWork}
        onClose={() => setIsViaPublicaOpen(false)}
      />

      <NameVotePanel userName={settings.userName} onNeedUserName={() => setIsNameDialogOpen(true)} onNotify={notify} />

      <div className="toast-stack" aria-live="polite">
        {/* Stays until clicked: the installed CGM Conector is older than the map needs. Clicking opens the sidebar's
            "CGM Conector" section, which says whether it updates by itself (store) or has to be replaced (by hand). */}
        {isConnectorOutdated && (
          <button className="toast update-toast" onClick={openConnectorSection}>
            <span className="event-badge" style={{ ["--pin-color" as string]: "#287c8a" }}>
              <Icon name="download" size={15} strokeWidth={2} />
            </span>
            <div className="grow">
              <div className="event-title">Actualizá CGM Conector a {MINIMUM_CONNECTOR_VERSION}</div>
              <div className="event-meta">{connectorSource() === "store" ? "Desde edge://extensions" : "Instalalo desde la tienda"}</div>
            </div>
            <span className="update-toast-action">Ver cómo</span>
          </button>
        )}
        {/* A newer version was published: the page reloads by itself after 60 seconds (not with a bus camera open), or on click (src/hooks/useAppUpdate.ts). */}
        {appUpdate.availableVersion && (
          <button className="toast update-toast" onClick={appUpdate.applyUpdate}>
            <span className="event-badge" style={{ ["--pin-color" as string]: "#287c8a" }}>
              <Icon name="refresh-cw" size={15} strokeWidth={2} />
            </span>
            <div className="grow">
              <div className="event-title">Nueva versión {appUpdate.availableVersion}</div>
              <div className="event-meta">{isWatchingBusCameras ? "Se actualiza al cerrar las cámaras de buses" : "Se actualiza sola en 1 min"}</div>
            </div>
            <span className="update-toast-action">Ahora</span>
          </button>
        )}
        {toasts.map((toast: Toast) => {
          const removeToast = (): void => leaveToasts((item: Toast) => item.toastIdentifier === toast.toastIdentifier);
          const openToast = (): void => {
            if (!toast.isPersistent) removeToast();
            if (toast.busNotice) openBusNotice(toast.busNotice);
            else if (toast.videoNotice) openVideoNotice(toast.videoNotice);
            else if (toast.slowTrafficNotice) openSlowTraffic(toast.slowTrafficNotice);
            else if (toast.eventIdentifier) openEvent(toast.eventIdentifier);
            else if (toast.coordinates) setFocusRequest({ coordinates: toast.coordinates, requestNumber: Date.now(), shouldKeepZoom: false });
          };
          const content: ReactNode = (
            <>
              {toast.busNotice ?? toast.videoNotice ? (
                <BusNoticeBadges notice={(toast.busNotice ?? toast.videoNotice)!} />
              ) : (
                <span className="event-badge" style={{ ["--pin-color" as string]: toast.color }}>
                  <Icon name={toast.iconName} size={15} strokeWidth={2} />
                </span>
              )}
              <div className="grow">
                <MarqueeText className="event-title" text={toast.text} />
                {toast.detail && <MarqueeText className="event-meta" text={toast.detail} />}
              </div>
            </>
          );
          // Opening the drawer slides these out to the right (they are listed in the drawer); confirmations stay.
          const tuckClass: string = toast.isLeaving || (isAlertsDrawerOpen && !toast.isFeedback) ? "is-tucked" : "";
          // A persistent toast is two buttons side by side: the message (frames the place) and "Descartar".
          return toast.isPersistent ? (
            <div key={toast.toastIdentifier} className={`toast is-persistent ${tuckClass}`} style={{ ["--toast-color" as string]: toast.color }} role="alert">
              <button className="toast-body" onClick={openToast}>{content}</button>
              <button className="toast-dismiss" onClick={removeToast} title="Descartar este aviso">Descartar</button>
            </div>
          ) : (
            <button key={toast.toastIdentifier} className={`toast ${tuckClass}`} style={{ ["--toast-color" as string]: toast.color }} onClick={openToast}>
              {content}
            </button>
          );
        })}
      </div>
      </div>

      {isNameDialogOpen && (
        <NameDialog
          initialFirstName={settings.firstName || settings.userName.split(" ")[0] || ""}
          initialLastName={settings.lastName || settings.userName.split(" ").slice(1).join(" ")}
          canCancel={Boolean(settings.firstName && settings.lastName)}
          onSave={saveOperatorName}
          onCancel={() => setIsNameDialogOpen(false)}
        />
      )}
      {isPointingToOtto && <SwitchSpotlight switchKeys={import.meta.env.DEV ? ["cameraBuses", "waze"] : ["cameraBuses"]} onEnd={() => setIsPointingToOtto(false)} />}
      {!isNameDialogOpen && isKeepTrafficUpdatedOpen && <KeepTrafficUpdatedDialog onClose={() => updateSettings({ keepTrafficUpdatedSeenAt: Date.now() })} />}
      {isVersionChangesOpen && <VersionChangesDialog onClose={closeVersionChanges} />}
      {/* Once per browser, after the name is in. */}
      {!isNameDialogOpen && isOttoUpdateOpen && (
        <OttoUpdateDialog canSignIn={hasBusCameraAccess} onSignIn={() => { closeOttoUpdate(); goToBusCameraSignIn(); }} onClose={closeOttoUpdate} />
      )}
    </div>
  );
}
