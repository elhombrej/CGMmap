// Root component. It wires together:
//   - useSharedState: Waze feed, shared tracked events with reviews and online users, polled from Apps Script,
//   - loadCameras: the My Maps camera layer, loaded once on open,
//   - useBusSession: the 40-second live-bus sessions,
//   - useViaPublica: the Intendencia's street works and closures, while that layer is on,
// and renders the map (MapView), the left Sidebar, one right drawer at a time (alerts, travel times or
// "vía pública"), toasts and the name dialog. All cross-panel state (what is selected, which drawer is
// open) lives here.

import { useAppUpdate, type AppUpdate } from "./hooks/useAppUpdate";
import { findApproachingCameraBuses } from "./buses/approachingBuses";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type L from "leaflet";

import type { LatitudeLongitude, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../shared/types";
import { persistMapView, usePersistentSettings } from "./settings";
import { useSharedState } from "./hooks/useSharedState";
import { useBusSession } from "./buses/useBusSession";
import { loadCameras, type CameraFeature } from "./map/parseKml";
import { readCached, writeCached } from "./browserCache";
import { MapView, type FocusRequest, type MapSelection } from "./map/MapView";
import { isWorkInForce } from "./viaPublica/workSchedule";
import { AlertPopup, CameraPopup, ControllerPopup, LinePopup, PlacePopup, SensorPopup, TrafficLightPopup, WorkPopup, type NearbyCamera, type NearbyWork } from "./components/FeaturePopup";
import type { ResolvedPlace } from "./geocoding/ideUruguay";
import { distanceMeters } from "./map/geometry";
import { Sidebar, type LoadStatus } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { AlertsDrawer } from "./components/AlertsDrawer";
import { TravelTimesDrawer } from "./components/TravelTimesDrawer";
import { ViaPublicaDrawer } from "./components/ViaPublicaDrawer";
import { useViaPublica } from "./viaPublica/useViaPublica";
import type { ViaPublicaWork } from "./viaPublica/viaPublica";
import { NameDialog, type OperatorName } from "./components/NameDialog";
import { Icon } from "./icons";
import { copyPlainText, describeEvent, formatClockTime } from "./format";
import { createWazeAreaFilter, type WazeAreaFilter } from "./waze/wazeArea";
import { useSensorStatus, type AcyclicaSensor, type SensorChange } from "./sensors/useSensorStatus";
import { NORMAL_CONTROLLER_STATUS, useControllerStatus, type ControllerChange, type OmniaController } from "./controllers/useControllerStatus";
import { controllerStatusColor } from "./map/mapLayers";
import { trafficLightGroupIdentifier, useTrafficLightReports, type TrafficLightGroup, type TrafficLightReport } from "./trafficLights/useTrafficLightReports";
import type { TrafficLightMarkState } from "./trafficLights/resolution";
import { TRAFFIC_LIGHT_COLORS } from "./map/mapLayers";
import { isConnectorInstalled } from "./connector/extensionConnector";
import type { WazeSnapshot } from "../shared/types";

// A toast is either a new event (clickable, opens it) or a short confirmation message.
interface Toast {
  toastIdentifier: number;
  text: string;
  iconName: string;
  color: string;
  eventIdentifier: string | null;
  // Where clicking the toast moves the map (a sensor), when it is not an event.
  coordinates?: LatitudeLongitude;
}

// A short beep for new events when the user enabled sound.
function playBeep(): void {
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
type RightPanel = "alerts" | "travelTimes" | "viaPublica";

const isNarrowScreen = (): boolean => window.matchMedia("(max-width: 760px)").matches;

export function App(): ReactElement {
  const [settings, updateSettings] = usePersistentSettings();
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(!isNarrowScreen());
  const [rightPanel, setRightPanel] = useState<RightPanel | null>(null);
  const isAlertsDrawerOpen: boolean = rightPanel === "alerts";
  const isTravelTimesOpen: boolean = rightPanel === "travelTimes";
  const isViaPublicaOpen: boolean = rightPanel === "viaPublica";
  // Opens a drawer, or closes it when it is already the open one.
  const toggleRightPanel = useCallback((panel: RightPanel): void => {
    setRightPanel((previous: RightPanel | null) => (previous === panel ? null : panel));
  }, []);
  const closeRightPanel = useCallback((panel: RightPanel): void => {
    setRightPanel((previous: RightPanel | null) => (previous === panel ? null : previous));
  }, []);
  // Asked until both first and last name are known (browsers from before the last name was asked see it once).
  const [isNameDialogOpen, setIsNameDialogOpen] = useState<boolean>(!settings.firstName || !settings.lastName);
  const [map, setMap] = useState<L.Map | null>(null);
  const [selection, setSelection] = useState<MapSelection | null>(null);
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
  const appUpdate: AppUpdate = useAppUpdate();
  // Re-renders "hace X min" texts twice a minute.
  const [now, setNow] = useState<number>(Date.now());
  const toastCounterReference = useRef<number>(0);
  const settingsReference = useRef(settings);
  settingsReference.current = settings;
  // The current Waze area filter, for the new-event handler (which is created before the cameras load).
  const areaFilterReference = useRef<WazeAreaFilter | null>(null);

  // Applies the chosen theme to the whole page (theme.css switches its tokens on data-theme="dark").
  useEffect(() => {
    document.documentElement.dataset.theme = settings.isDarkMode ? "dark" : "light";
  }, [settings.isDarkMode]);

  useEffect(() => {
    const timer: number = window.setInterval(() => setNow(Date.now()), 30000);
    return () => window.clearInterval(timer);
  }, []);

  const showToast = useCallback((toast: Omit<Toast, "toastIdentifier">, durationMilliseconds: number): void => {
    const toastIdentifier: number = ++toastCounterReference.current;
    setToasts((previous: Toast[]) => [...previous, { ...toast, toastIdentifier }]);
    window.setTimeout(() => setToasts((previous: Toast[]) => previous.filter((item: Toast) => item.toastIdentifier !== toastIdentifier)), durationMilliseconds);
  }, []);

  const notify = useCallback((message: string, isOk: boolean): void => {
    showToast({ text: message, iconName: isOk ? "check" : "x", color: isOk ? "#16a34a" : "#db2424", eventIdentifier: null }, 2500);
  }, [showToast]);

  // New events from the server: toasts, sound and browser notification, only for the kinds this user follows.
  const handleNewEvents = useCallback((newEvents: TrackedEvent[]): void => {
    const currentSettings = settingsReference.current;
    const areaFilter: WazeAreaFilter | null = areaFilterReference.current;
    const watchedEvents: TrackedEvent[] = newEvents
      .filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? currentSettings.watchAccidents : currentSettings.watchStopped))
      .filter((trackedEvent: TrackedEvent) => !areaFilter || (areaFilter.isEventCovered(trackedEvent) && !areaFilter.isStale(trackedEvent.publishedAt)));
    if (!watchedEvents.length) return;
    if (watchedEvents.length <= 3) {
      watchedEvents.forEach((trackedEvent: TrackedEvent) =>
        showToast({ text: describeEvent(trackedEvent), iconName: trackedEvent.iconName, color: trackedEvent.color, eventIdentifier: trackedEvent.identifier }, 9000),
      );
    } else {
      showToast({ text: `${watchedEvents.length} eventos nuevos`, iconName: "bell", color: "#287c8a", eventIdentifier: null }, 9000);
    }
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted") {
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
    changes.slice(0, 4).forEach(({ sensor, hasGoneDown }: SensorChange) => {
      showToast(
        { text: `${hasGoneDown ? "Sensor caído" : "Sensor de nuevo en línea"} · ${sensor.name}`, iconName: hasGoneDown ? "wifi-off" : "radio", color: hasGoneDown ? "#db2424" : "#16a34a", eventIdentifier: null, coordinates: sensor.coordinates },
        hasGoneDown ? 15000 : 9000,
      );
    });
    if (changes.length > 4) showToast({ text: `${changes.length} sensores cambiaron de estado`, iconName: "radio", color: "#287c8a", eventIdentifier: null }, 9000);
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted") {
      try {
        const first: SensorChange = changes[0];
        new Notification(changes.length === 1 ? `${first.hasGoneDown ? "Sensor caído" : "Sensor en línea"}: ${first.sensor.name}` : `${changes.length} sensores cambiaron de estado`, { body: "Mapa CGM · Acyclica" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  const sensorStatus = useSensorStatus(handleSensorChanges);

  // Omnia controller out of "On" / back to "On" (only while "Controladores Omnia" is on): a toast per controller
  // (clicking it frames the corner), the sound and a browser notice. Many at once (the first poll, or a power
  // cut in a zone) become one summary toast.
  const handleControllerChanges = useCallback((changes: ControllerChange[]): void => {
    const currentSettings = settingsReference.current;
    const describe = ({ controller }: ControllerChange): string =>
      controller.isAlarm ? `Controlador ${controller.shortNumber} en ${controller.status} · ${controller.intersection}` : `Controlador ${controller.shortNumber} de nuevo en ${NORMAL_CONTROLLER_STATUS} · ${controller.intersection}`;
    if (changes.length <= 4) {
      changes.forEach((change: ControllerChange) => {
        const { controller } = change;
        showToast(
          { text: describe(change), iconName: "traffic-light", color: controller.isAlarm ? controllerStatusColor(controller.status) : "#16a34a", eventIdentifier: null, coordinates: controller.coordinates },
          controller.isAlarm ? 15000 : 9000,
        );
      });
    } else {
      const alarmCount: number = changes.filter((change: ControllerChange) => change.controller.isAlarm).length;
      showToast({ text: `${changes.length} controladores cambiaron de estado · ${alarmCount} fuera de On`, iconName: "traffic-light", color: "#db2424", eventIdentifier: null }, 15000);
    }
    if (currentSettings.playSound) playBeep();
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted") {
      try {
        new Notification(changes.length === 1 ? describe(changes[0]) : `${changes.length} controladores cambiaron de estado`, { body: "Mapa CGM · Omnia" });
      } catch {
        // Some browsers only allow notifications from a service worker: ignore.
      }
    }
  }, [showToast]);
  const controllerStatus = useControllerStatus(settings.watchControllers, handleControllerChanges);

  // New traffic-light reports from the intake sheet: a toast per report (clicking it frames the corner, when it
  // could be placed), the sound and a browser notice, like a new event. Only while the "Semáforos" switch is on.
  const handleNewTrafficLightReports = useCallback((reports: TrafficLightReport[]): void => {
    const currentSettings = settingsReference.current;
    reports.slice(0, 4).forEach((report: TrafficLightReport) => {
      const where: string = report.place?.label || report.locationText || "sin ubicación";
      showToast(
        {
          text: `Semáforo · ${report.reason || "reporte"} · ${where}${report.place?.coordinates ? "" : report.place ? " (sin ubicar)" : " (buscando ubicación)"}`,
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
    if (currentSettings.browserNotifications && "Notification" in window && Notification.permission === "granted") {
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

  const sharedState = useSharedState(settings.userName, handleNewEvents);
  // Pulled out so callbacks depend on the stable function, not on the state object that changes every render.
  const sendReview = sharedState.sendReview;
  const sendView = sharedState.sendView;
  const busSession = useBusSession(map);
  // With the CGM Conector installed the works load even while the layer is off, so stopped vehicles can be
  // checked against them ("Posible evento previsto"); the map only draws them while the layer is on.
  const viaPublica = useViaPublica(settings.showViaPublica || isConnectorInstalled(), settings.viaPublicaStates, settings.viaPublicaKind);
  const mapWorks: ViaPublicaWork[] = settings.showViaPublica ? viaPublica.works : [];

  // Server-side errors (for example a review on an expired event) appear as toasts.
  useEffect(() => {
    if (sharedState.lastServerError) notify(sharedState.lastServerError.message, false);
  }, [sharedState.lastServerError, notify]);

  // My Maps loads every time the app opens; no manual refresh needed.
  useEffect(() => {
    loadCameras()
      .then((loadedCameras: CameraFeature[]) => {
        // The same list keeps the same array, so the map does not redraw its 600+ pins for nothing.
        setCameras((previous: CameraFeature[]) => (JSON.stringify(previous) === JSON.stringify(loadedCameras) ? previous : loadedCameras));
        writeCached("cameras", loadedCameras);
        setCameraStatus({ message: `${loadedCameras.length} cámaras · ${formatClockTime(Date.now())}`, isError: false });
      })
      .catch((error: unknown) => {
        // With a saved copy on screen the failure is only a note; the cameras stay usable.
        const reason: string = error instanceof Error ? error.message : String(error);
        setCameraStatus(savedCameras ? { message: `${savedCameras.value.length} cámaras guardadas · no se pudo actualizar (${reason})`, isError: true } : { message: "No se pudo cargar: " + reason, isError: true });
      });
    // Only the first open loads the list.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Which Waze reports count (sidebar "Zona de Waze", src/waze/wazeArea.ts).
  const areaFilter: WazeAreaFilter = useMemo(
    () =>
      createWazeAreaFilter(
        { wazeArea: settings.wazeArea, wazeCameraRadiusMeters: settings.wazeCameraRadiusMeters, hideWazeRoutes: settings.hideWazeRoutes, staleAfterHours: settings.staleAfterHours },
        cameras.map((camera: CameraFeature) => camera.coordinates),
      ),
    [settings.wazeArea, settings.wazeCameraRadiusMeters, settings.hideWazeRoutes, settings.staleAfterHours, cameras],
  );
  areaFilterReference.current = areaFilter;

  // Which events are past the age limit right now, as text. The clock ticks twice a minute, but the answer
  // rarely changes; the two memos below depend on this text instead of on `now`, so they keep the same objects
  // between ticks and the map does not redraw every Waze pin and line (and the open popup does not re-render).
  const staleSignature: string =
    (sharedState.wazeSnapshot?.alerts ?? []).filter((alert: WazeAlertFeature) => alert.priorityKind && areaFilter.isStale(alert.publishedAt, now)).map((alert: WazeAlertFeature) => alert.identifier).join("|") +
    "#" +
    sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => areaFilter.isStale(trackedEvent.publishedAt, now)).map((trackedEvent: TrackedEvent) => trackedEvent.identifier).join("|");

  // The Waze feed inside the covered area. Accidents and stopped vehicles older than the limit become ordinary
  // reports: same pin family as the rest, no blinking, no review buttons.
  const wazeSnapshot: WazeSnapshot | null = useMemo(() => {
    const snapshot: WazeSnapshot | null = sharedState.wazeSnapshot;
    if (!snapshot) return null;
    return {
      ...snapshot,
      alerts: snapshot.alerts
        .filter(areaFilter.isAlertCovered)
        .map((alert: WazeAlertFeature) => (alert.priorityKind && areaFilter.isStale(alert.publishedAt) ? { ...alert, priorityKind: null, color: "#57534e" } : alert)),
      lines: snapshot.lines.filter(areaFilter.isLineCovered),
    };
    // `staleSignature` re-checks the age limit as time passes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sharedState.wazeSnapshot, areaFilter, staleSignature]);

  // The shared accidents and stopped vehicles inside the area that Waze reports right now (drawer, unread
  // count, map rings, search). There is no history: the server keeps an ended event only for a few minutes, in
  // case Waze sends it again, and it is hidden here as soon as it ends.
  const trackedEvents: TrackedEvent[] = useMemo(
    () => sharedState.trackedEvents.filter((trackedEvent: TrackedEvent) => trackedEvent.isActive && areaFilter.isEventCovered(trackedEvent) && !areaFilter.isStale(trackedEvent.publishedAt, now)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [sharedState.trackedEvents, areaFilter, staleSignature],
  );

  // Fast lookups for the popup and selection coordinates.
  const alertsByIdentifier: Map<string, WazeAlertFeature> = useMemo(
    () => new Map((wazeSnapshot?.alerts ?? []).map((alert: WazeAlertFeature) => [alert.identifier, alert])),
    [wazeSnapshot],
  );
  const linesByIdentifier: Map<string, WazeLineFeature> = useMemo(
    () => new Map((wazeSnapshot?.lines ?? []).map((line: WazeLineFeature) => [line.identifier, line])),
    [wazeSnapshot],
  );
  const eventsByIdentifier: Map<string, TrackedEvent> = useMemo(
    () => new Map(trackedEvents.map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent])),
    [trackedEvents],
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
  const controllersByIdentifier: Map<string, OmniaController> = useMemo(
    () => new Map(controllerStatus.controllers.map((controller: OmniaController) => [controller.identifier, controller])),
    [controllerStatus.controllers],
  );
  const sensorsByIdentifier: Map<string, AcyclicaSensor> = useMemo(
    () => new Map(sensorStatus.sensors.map((sensor: AcyclicaSensor) => [String(sensor.identifier), sensor])),
    [sensorStatus.sensors],
  );

  // Where the popup should sit for the current selection.
  const selectionCoordinates: LatitudeLongitude | null = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "alert") return alertsByIdentifier.get(selection.identifier)?.coordinates ?? eventsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "event") return eventsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "camera") return camerasByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "place") return pickedPlace?.coordinates ?? null;
    if (selection.kind === "work") return worksByIdentifier.get(selection.identifier)?.center ?? null;
    if (selection.kind === "sensor") return sensorsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "controller") return controllersByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "trafficLight") return trafficLightGroupsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    const lineCoordinates: LatitudeLongitude[] | undefined = linesByIdentifier.get(selection.identifier)?.coordinates;
    return lineCoordinates ? lineCoordinates[Math.floor(lineCoordinates.length / 2)] : null;
  }, [selection, alertsByIdentifier, eventsByIdentifier, camerasByIdentifier, linesByIdentifier, pickedPlace, worksByIdentifier, sensorsByIdentifier, controllersByIdentifier, trafficLightGroupsByIdentifier]);

  // Reviewing needs a name, because the name is what everybody else sees.
  const handleReview = useCallback((eventIdentifier: string, status: ReviewStatus | null): void => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    sendReview(eventIdentifier, status);
  }, [sendReview]);

  const sendComment = sharedState.sendComment;
  const handleComment = useCallback(async (eventIdentifier: string, text: string): Promise<boolean> => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return false;
    }
    return sendComment(eventIdentifier, text);
  }, [sendComment]);

  // Opening an accident or stopped vehicle (on the map, in the drawer or from a toast) tells everyone this
  // user looked at it: useSharedState adds the name to the event's viewers once, and the pin gets a light
  // blue ring until someone marks it "Visto" or "No ubicable". It waits for the event to be in the shared
  // list, so a popup opened before the first poll is still recorded once the list arrives.
  const selectedTrackedEvent: TrackedEvent | undefined =
    selection && (selection.kind === "alert" || selection.kind === "event") ? eventsByIdentifier.get(selection.identifier) : undefined;
  const selectedTrackedEventIdentifier: string | null = selectedTrackedEvent?.identifier ?? null;
  useEffect(() => {
    if (selectedTrackedEventIdentifier && settings.userName) sendView(selectedTrackedEventIdentifier);
  }, [selectedTrackedEventIdentifier, settings.userName, sendView]);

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
    () => controllerStatus.controllers.filter((controller: OmniaController) => controller.isAlarm),
    [controllerStatus.controllers],
  );
  const downSensors: AcyclicaSensor[] = useMemo(
    () => sensorStatus.sensors.filter((sensor: AcyclicaSensor) => sensor.isDown && !sensor.isIgnored),
    [sensorStatus.sensors],
  );

  const openWork = useCallback((work: ViaPublicaWork): void => {
    setSelection({ kind: "work", identifier: work.identifier });
    setFocusRequest({ coordinates: work.center, requestNumber: Date.now(), shouldKeepZoom: false, bounds: work.lines.flat() });
    if (isNarrowScreen()) closeRightPanel("viaPublica");
  }, [closeRightPanel]);

  // The first name goes into "Recibe" and "Registra" when an event is copied for the incident sheet.
  const operatorFirstName: string = settings.firstName || settings.userName.split(" ")[0] || "";

  // A "vía pública" work within 80 m of a stopped vehicle, a Waze alert or a congestion line ("demora"): the
  // vehicle or the slowdown may belong to it. Accidents are skipped: a crash is never a planned event.
  // A congestion line is checked along its whole length, not only at its middle point.
  const selectedPointsForWork: LatitudeLongitude[] = useMemo(() => {
    if (!selection) return [];
    if (selection.kind === "line") {
      const line: WazeLineFeature | undefined = linesByIdentifier.get(selection.identifier);
      return line && line.layer === "jams" ? line.coordinates : [];
    }
    if (selection.kind !== "alert" && selection.kind !== "event") return [];
    const isAccident: boolean =
      alertsByIdentifier.get(selection.identifier)?.alertType === "ACCIDENT" ||
      eventsByIdentifier.get(selection.identifier)?.kind === "accident";
    return !isAccident && selectionCoordinates ? [selectionCoordinates] : [];
  }, [selection, linesByIdentifier, alertsByIdentifier, eventsByIdentifier, selectionCoordinates]);
  // With "Buses con cámara cerca" checked in the popup, opening an accident or stopped vehicle starts the
  // camera-bus session (40 s, src/buses/useBusSession.ts) and shows on the map only the camera buses that are
  // at the spot or heading toward it (src/buses/approachingBuses.ts; buses whose heading is not known yet wait
  // for it). Closing the popup ends a session that this checkbox started, so the other camera buses never
  // appear. Nothing is listed: the operator clicks a bus on the map to copy its name.
  const isPrioritySelection: boolean = Boolean(
    selection && (selection.kind === "event" || (selection.kind === "alert" && (alertsByIdentifier.get(selection.identifier)?.priorityKind || eventsByIdentifier.has(selection.identifier)))),
  );
  const { setShowCameraBuses, setFocusedBusIdentifiers } = busSession;
  const didAutoStartBusesReference = useRef<boolean>(false);
  const isAutoLoadActive: boolean = isPrioritySelection && settings.autoLoadCameraBuses;
  useEffect(() => {
    if (!isAutoLoadActive) return;
    if (!busSession.showCameraBuses) didAutoStartBusesReference.current = true;
    setShowCameraBuses(true);
    // Only the selected event matters here, not every bus refresh.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAutoLoadActive, selection?.identifier, setShowCameraBuses]);
  const focusedBusIdentifiers: Set<string> | null = useMemo(() => {
    if (!isAutoLoadActive || !selectionCoordinates) return null;
    const approaching = findApproachingCameraBuses(busSession.latestBuses, selectionCoordinates, { maximum: 40, includeUnknownHeading: false });
    return new Set(approaching.map((suggestion) => suggestion.bus.identifier));
  }, [isAutoLoadActive, selectionCoordinates, busSession.latestBuses]);
  useEffect(() => {
    setFocusedBusIdentifiers(focusedBusIdentifiers);
    if (!focusedBusIdentifiers && didAutoStartBusesReference.current) {
      didAutoStartBusesReference.current = false;
      setShowCameraBuses(false);
    }
  }, [focusedBusIdentifiers, setFocusedBusIdentifiers, setShowCameraBuses]);
  const changeAutoLoadCameraBuses = useCallback((isOn: boolean): void => updateSettings({ autoLoadCameraBuses: isOn }), [updateSettings]);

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

  // The React content of the single map popup, rendered by MapView through a portal.
  const popupContent: ReactNode = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "alert" || selection.kind === "event") {
      return (
        <AlertPopup
          alert={alertsByIdentifier.get(selection.identifier)}
          trackedEvent={eventsByIdentifier.get(selection.identifier)}
          isOnline={isOnline}
          onReview={handleReview}
          onComment={handleComment}
          operatorFirstName={operatorFirstName}
          onNotify={notify}
          nearbyWork={selectedNearbyWork}
          onOpenWork={openWork}
          wazeFetchedAt={wazeSnapshot?.fetchedAt ?? null}
          autoLoadBuses={settings.autoLoadCameraBuses}
          onChangeAutoLoadBuses={changeAutoLoadCameraBuses}
        />
      );
    }
    if (selection.kind === "line") return <LinePopup line={linesByIdentifier.get(selection.identifier)} operatorFirstName={operatorFirstName} onNotify={notify} nearbyWork={selectedNearbyWork} onOpenWork={openWork} />;
    if (selection.kind === "work") return <WorkPopup work={worksByIdentifier.get(selection.identifier)} onNotify={notify} />;
    if (selection.kind === "trafficLight") return <TrafficLightPopup group={trafficLightGroupsByIdentifier.get(selection.identifier)} onMark={markTrafficLights} onNotify={notify} />;
    if (selection.kind === "sensor") return <SensorPopup sensor={sensorsByIdentifier.get(selection.identifier)} now={now} onCopied={notify} />;
    if (selection.kind === "controller") return <ControllerPopup controller={controllersByIdentifier.get(selection.identifier)} now={now} onCopied={notify} />;
    if (selection.kind === "place") return <PlacePopup place={pickedPlace} nearbyCameras={nearbyCameras} onPickCamera={pickCamera} onClear={clearPlace} />;
    return <CameraPopup camera={camerasByIdentifier.get(selection.identifier)} onCopied={notify} />;
    // `now` keeps "hace X min" inside the popup current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, alertsByIdentifier, eventsByIdentifier, linesByIdentifier, camerasByIdentifier, isOnline, handleReview, notify, now, pickedPlace, nearbyCameras, pickCamera, clearPlace, worksByIdentifier, operatorFirstName, selectedNearbyWork, openWork, sensorsByIdentifier, controllersByIdentifier, settings.autoLoadCameraBuses, changeAutoLoadCameraBuses, wazeSnapshot, trafficLightGroupsByIdentifier, markTrafficLights, handleComment]);

  // Opens an event from the drawer or a toast: pan there at the current zoom and show its popup with the review buttons.
  const openEvent = useCallback((eventIdentifier: string): void => {
    const trackedEvent: TrackedEvent | undefined = eventsByIdentifier.get(eventIdentifier);
    if (!trackedEvent) return;
    setSelection({ kind: alertsByIdentifier.has(eventIdentifier) ? "alert" : "event", identifier: eventIdentifier });
    setFocusRequest({ coordinates: trackedEvent.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [eventsByIdentifier, alertsByIdentifier, closeRightPanel]);

  // The "Vía pública" switch in the sidebar: turning it on shows the layer and opens its drawer with the
  // options; turning it off hides the layer and closes the drawer if it was open.
  const setViaPublicaLayer = useCallback((isChecked: boolean): void => {
    updateSettings({ showViaPublica: isChecked });
    if (isChecked) setRightPanel("viaPublica");
    else closeRightPanel("viaPublica");
  }, [updateSettings, closeRightPanel]);

  // Unread = active, followed events this browser has not seen in the drawer yet.
  const seenIdentifiers: Set<string> = useMemo(() => new Set(settings.seenEventIdentifiers), [settings.seenEventIdentifiers]);
  const unreadIdentifiers: Set<string> = useMemo(
    () =>
      new Set(
        trackedEvents
          .filter((trackedEvent: TrackedEvent) => trackedEvent.isActive && !seenIdentifiers.has(trackedEvent.identifier))
          .filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped))
          .map((trackedEvent: TrackedEvent) => trackedEvent.identifier),
      ),
    [trackedEvents, seenIdentifiers, settings.watchAccidents, settings.watchStopped],
  );

  // While the drawer is open, everything in it counts as read. Only identifiers still in the 24-hour list are kept.
  useEffect(() => {
    if (!isAlertsDrawerOpen || unreadIdentifiers.size === 0) return;
    updateSettings({ seenEventIdentifiers: trackedEvents.map((trackedEvent: TrackedEvent) => trackedEvent.identifier) });
  }, [isAlertsDrawerOpen, unreadIdentifiers, trackedEvents, updateSettings]);

  const enableBrowserNotifications = async (): Promise<void> => {
    const permission: NotificationPermission = "Notification" in window ? await Notification.requestPermission() : "denied";
    updateSettings({ browserNotifications: permission === "granted" });
    if (permission !== "granted") notify("El navegador no permitió los avisos", false);
  };

  // A camera pin was clicked: copy its name for the video system (the hover card shows the rest).
  const copyCameraName = useCallback(async (camera: CameraFeature): Promise<void> => {
    const isCopied: boolean = await copyPlainText(camera.name);
    notify(isCopied ? `Copiado: ${camera.name}` : "No se pudo copiar", isCopied);
  }, [notify]);

  const saveOperatorName = (name: OperatorName): void => {
    updateSettings({ firstName: name.firstName, lastName: name.lastName, userName: `${name.firstName} ${name.lastName}` });
    setIsNameDialogOpen(false);
  };

  const sensorLoadStatus: LoadStatus = sensorStatus.errorMessage
    ? { message: `error (${sensorStatus.errorMessage})`, isError: true }
    : sensorStatus.loadedAt
      ? { message: `${sensorStatus.sensors.length} en Montevideo · ${sensorStatus.downCount ? `${sensorStatus.downCount} caído${sensorStatus.downCount === 1 ? "" : "s"}` : "todos funcionando"} · ${formatClockTime(sensorStatus.loadedAt)}`, isError: sensorStatus.downCount > 0 }
      : { message: "Cargando…", isError: false };

  const controllerLoadStatus: LoadStatus = controllerStatus.errorMessage
    ? { message: `error (${controllerStatus.errorMessage})`, isError: true }
    : controllerStatus.loadedAt
      ? { message: `${controllerStatus.controllers.length} controladores · ${controllerStatus.alarmCount ? `${controllerStatus.alarmCount} fuera de On` : "todos en On"} · ${formatClockTime(controllerStatus.loadedAt)}`, isError: controllerStatus.alarmCount > 0 }
      : { message: "Cargando…", isError: false };
  const trafficLightOpenCount: number = trafficLights.groups.filter((group: TrafficLightGroup) => group.statusKind !== "resolved").length;
  const trafficLightLoadStatus: LoadStatus = trafficLights.errorMessage
    ? { message: `error (${trafficLights.errorMessage})`, isError: true }
    : trafficLights.loadedAt
      ? { message: `${trafficLightOpenCount} esquina${trafficLightOpenCount === 1 ? "" : "s"} con reportes abiertos · ${formatClockTime(trafficLights.loadedAt)}`, isError: false }
      : { message: "Cargando…", isError: false };

  const wazeStatus: LoadStatus = wazeSnapshot
    ? wazeSnapshot.errorMessage
      ? { message: `error (${wazeSnapshot.errorMessage})`, isError: true }
      : { message: `${wazeSnapshot.alerts.length} alertas · ${formatClockTime(wazeSnapshot.fetchedAt)}`, isError: false }
    : { message: isOnline ? "Cargando…" : "esperando al servidor", isError: sharedState.connectionState === "offline" };

  // `drawer-wide` widens the right drawer for the travel-times table (theme.css moves the map edge with it).
  const isDetailDrawerStyle: boolean = settings.detailStyle === "drawer";
  const isDetailOpen: boolean = isDetailDrawerStyle && Boolean(selection && selectionCoordinates);
  const shellClasses: string = ["app-shell", isSidebarOpen ? "has-sidebar" : "", rightPanel ? "has-drawer" : "", isTravelTimesOpen ? "drawer-wide" : "", isDetailOpen ? "has-detail" : ""].join(" ");

  return (
    <div className={shellClasses}>
      <TopBar
        cameras={cameras}
        trackedEvents={trackedEvents}
        onOpenEvent={openEvent}
        onPickCamera={pickCamera}
        onPickPlace={pickPlace}
        isSidebarOpen={isSidebarOpen}
        onToggleSidebar={() => setIsSidebarOpen((previous: boolean) => !previous)}
        isAlertsDrawerOpen={isAlertsDrawerOpen}
        unreadCount={unreadIdentifiers.size}
        onToggleAlerts={() => toggleRightPanel("alerts")}
        userName={settings.userName}
        onEditName={() => setIsNameDialogOpen(true)}
      />

      {/* Everything under the top bar. Panels, drawers and toasts are positioned inside this box. */}
      <div className="app-body">
      <MapView
        wazeSnapshot={wazeSnapshot}
        trackedEvents={trackedEvents}
        cameras={cameras}
        pickedPlace={pickedPlace}
        viaPublicaWorks={mapWorks}
        sensors={sensorStatus.sensors}
        showSensors={settings.showSensors}
        controllers={controllerStatus.controllers}
        trafficLightGroups={settings.showTrafficLights ? trafficLights.groups : []}
        onCameraClick={(camera: CameraFeature) => void copyCameraName(camera)}
        showCameras={settings.showCameras}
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
        <header className="detail-header">
          <span className="eyebrow grow">Detalle</span>
          <button className="icon-button" onClick={() => setSelection(null)} title="Cerrar detalle" aria-label="Cerrar detalle">
            <Icon name="x" size={18} />
          </button>
        </header>
        {/* Keyed by the selection, so another item starts scrolled to the top. */}
        <div key={selection ? `${selection.kind}:${selection.identifier}` : ""} className="panel-scroll">
          {isDetailDrawerStyle ? popupContent : null}
        </div>
      </aside>

      <Sidebar
        isOpen={isSidebarOpen}
        settings={settings}
        updateSettings={updateSettings}
        cameraCount={cameras.length}
        wazeAlertCount={wazeSnapshot?.alerts.length ?? 0}
        cameraStatus={cameraStatus}
        wazeStatus={wazeStatus}
        sensorStatus={sensorLoadStatus}
        sensorDownCount={sensorStatus.downCount}
        controllerStatus={controllerLoadStatus}
        controllerAlarmCount={controllerStatus.alarmCount}
        trafficLightStatus={trafficLightLoadStatus}
        trafficLightOpenCount={trafficLightOpenCount}
        unplacedTrafficLightReports={trafficLights.unplaced}
        busSession={busSession}
        isTravelTimesOpen={isTravelTimesOpen}
        onToggleTravelTimes={() => toggleRightPanel("travelTimes")}
        viaPublicaCount={viaPublica.works.length}
        isViaPublicaOpen={isViaPublicaOpen}
        onSetViaPublicaLayer={setViaPublicaLayer}
        onToggleViaPublica={() => toggleRightPanel("viaPublica")}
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
        onEnableBrowserNotifications={() => void enableBrowserNotifications()}
        now={now}
        trafficLightReports={trafficLights.recentOpenReports}
        isLookingUpTrafficLightPlaces={trafficLights.isLookingUpPlaces}
        onOpenTrafficLight={openTrafficLight}
        removedTrafficLightKeys={trafficLights.removedKeys}
        onMarkTrafficLights={markTrafficLights}
        downSensors={downSensors}
        onOpenSensor={openSensor}
        alarmedControllers={settings.watchControllers ? alarmedControllers : null}
        onOpenController={openController}
      />

      <TravelTimesDrawer isOpen={isTravelTimesOpen} userName={settings.userName} onClose={() => closeRightPanel("travelTimes")} onNotify={notify} />

      <ViaPublicaDrawer
        isOpen={isViaPublicaOpen}
        settings={settings}
        updateSettings={updateSettings}
        data={viaPublica}
        onOpenWork={openWork}
        onClose={() => closeRightPanel("viaPublica")}
      />

      <div className="toast-stack" aria-live="polite">
        {/* Stays until clicked: a newer version was published (src/hooks/useAppUpdate.ts). */}
        {appUpdate.availableVersion && (
          <button className="toast update-toast" onClick={appUpdate.applyUpdate}>
            <span className="event-badge" style={{ ["--pin-color" as string]: "#287c8a" }}>
              <Icon name="refresh-cw" size={15} strokeWidth={2} />
            </span>
            Nueva versión {appUpdate.availableVersion} disponible
            <span className="update-toast-action">Actualizar</span>
          </button>
        )}
        {toasts.map((toast: Toast) => (
          <button
            key={toast.toastIdentifier}
            className="toast"
            onClick={() => {
              setToasts((previous: Toast[]) => previous.filter((item: Toast) => item.toastIdentifier !== toast.toastIdentifier));
              if (toast.eventIdentifier) openEvent(toast.eventIdentifier);
              else if (toast.coordinates) setFocusRequest({ coordinates: toast.coordinates, requestNumber: Date.now(), shouldKeepZoom: false });
            }}
          >
            <span className="event-badge" style={{ ["--pin-color" as string]: toast.color }}>
              <Icon name={toast.iconName} size={15} strokeWidth={2} />
            </span>
            {toast.text}
          </button>
        ))}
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
    </div>
  );
}
