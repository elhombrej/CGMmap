// Root component. It wires together:
//   - useSharedState: Waze feed, shared tracked events with reviews and online users, polled from Apps Script,
//   - loadCameras: the My Maps camera layer, loaded once on open,
//   - useBusSession: the 40-second live-bus sessions,
//   - useViaPublica: the Intendencia's street works and closures, while that layer is on,
// and renders the map (MapView), the left Sidebar, one right drawer at a time (alerts, travel times or
// "vía pública"), toasts and the name dialog. All cross-panel state (what is selected, which drawer is
// open) lives here.

import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import type L from "leaflet";

import type { LatitudeLongitude, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../shared/types";
import { persistMapView, usePersistentSettings } from "./settings";
import { useSharedState } from "./hooks/useSharedState";
import { useBusSession } from "./buses/useBusSession";
import { loadCameras, type CameraFeature } from "./map/parseKml";
import { MapView, fitMapToContent, type FocusRequest, type MapSelection } from "./map/MapView";
import { AlertPopup, CameraPopup, LinePopup, PlacePopup, WorkPopup, type NearbyCamera } from "./components/FeaturePopup";
import type { ResolvedPlace } from "./geocoding/ideUruguay";
import { distanceMeters } from "./map/geometry";
import { Sidebar, type LoadStatus } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { AlertsDrawer } from "./components/AlertsDrawer";
import { TravelTimesDrawer } from "./components/TravelTimesDrawer";
import { ViaPublicaDrawer } from "./components/ViaPublicaDrawer";
import { useViaPublica } from "./viaPublica/useViaPublica";
import type { ViaPublicaWork } from "./viaPublica/viaPublica";
import { NameDialog } from "./components/NameDialog";
import { Icon } from "./icons";
import { describeEvent, formatClockTime } from "./format";

// A toast is either a new event (clickable, opens it) or a short confirmation message.
interface Toast {
  toastIdentifier: number;
  text: string;
  iconName: string;
  color: string;
  eventIdentifier: string | null;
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
  const [isNameDialogOpen, setIsNameDialogOpen] = useState<boolean>(!settings.userName);
  const [map, setMap] = useState<L.Map | null>(null);
  const [selection, setSelection] = useState<MapSelection | null>(null);
  const [focusRequest, setFocusRequest] = useState<FocusRequest | null>(null);
  const [cameras, setCameras] = useState<CameraFeature[]>([]);
  const [cameraStatus, setCameraStatus] = useState<LoadStatus>({ message: "Cargando…", isError: false });
  // The place picked in the address search; MapView draws it and its popup lists the nearest cameras.
  const [pickedPlace, setPickedPlace] = useState<ResolvedPlace | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  // Re-renders "hace X min" texts twice a minute.
  const [now, setNow] = useState<number>(Date.now());
  const toastCounterReference = useRef<number>(0);
  const settingsReference = useRef(settings);
  settingsReference.current = settings;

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
    const watchedEvents: TrackedEvent[] = newEvents.filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? currentSettings.watchAccidents : currentSettings.watchStopped));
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

  const sharedState = useSharedState(settings.userName, handleNewEvents);
  // Pulled out so callbacks depend on the stable function, not on the state object that changes every render.
  const sendReview = sharedState.sendReview;
  const sendView = sharedState.sendView;
  const busSession = useBusSession(map);
  const viaPublica = useViaPublica(settings.showViaPublica, settings.viaPublicaStates, settings.viaPublicaKind);

  // Server-side errors (for example a review on an expired event) appear as toasts.
  useEffect(() => {
    if (sharedState.lastServerError) notify(sharedState.lastServerError.message, false);
  }, [sharedState.lastServerError, notify]);

  // My Maps loads every time the app opens; no manual refresh needed.
  useEffect(() => {
    loadCameras()
      .then((loadedCameras: CameraFeature[]) => {
        setCameras(loadedCameras);
        setCameraStatus({ message: `${loadedCameras.length} cámaras · ${formatClockTime(Date.now())}`, isError: false });
      })
      .catch((error: unknown) => setCameraStatus({ message: "No se pudo cargar: " + (error instanceof Error ? error.message : String(error)), isError: true }));
  }, []);

  // Fast lookups for the popup and selection coordinates.
  const alertsByIdentifier: Map<string, WazeAlertFeature> = useMemo(
    () => new Map((sharedState.wazeSnapshot?.alerts ?? []).map((alert: WazeAlertFeature) => [alert.identifier, alert])),
    [sharedState.wazeSnapshot],
  );
  const linesByIdentifier: Map<string, WazeLineFeature> = useMemo(
    () => new Map((sharedState.wazeSnapshot?.lines ?? []).map((line: WazeLineFeature) => [line.identifier, line])),
    [sharedState.wazeSnapshot],
  );
  const eventsByIdentifier: Map<string, TrackedEvent> = useMemo(
    () => new Map(sharedState.trackedEvents.map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent])),
    [sharedState.trackedEvents],
  );
  const camerasByIdentifier: Map<string, CameraFeature> = useMemo(() => new Map(cameras.map((camera: CameraFeature) => [camera.identifier, camera])), [cameras]);
  const worksByIdentifier: Map<string, ViaPublicaWork> = useMemo(
    () => new Map(viaPublica.works.map((work: ViaPublicaWork) => [work.identifier, work])),
    [viaPublica.works],
  );

  // Where the popup should sit for the current selection.
  const selectionCoordinates: LatitudeLongitude | null = useMemo(() => {
    if (!selection) return null;
    if (selection.kind === "alert") return alertsByIdentifier.get(selection.identifier)?.coordinates ?? eventsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "event") return eventsByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "camera") return camerasByIdentifier.get(selection.identifier)?.coordinates ?? null;
    if (selection.kind === "place") return pickedPlace?.coordinates ?? null;
    if (selection.kind === "work") return worksByIdentifier.get(selection.identifier)?.center ?? null;
    const lineCoordinates: LatitudeLongitude[] | undefined = linesByIdentifier.get(selection.identifier)?.coordinates;
    return lineCoordinates ? lineCoordinates[Math.floor(lineCoordinates.length / 2)] : null;
  }, [selection, alertsByIdentifier, eventsByIdentifier, camerasByIdentifier, linesByIdentifier, pickedPlace, worksByIdentifier]);

  // Reviewing needs a name, because the name is what everybody else sees.
  const handleReview = useCallback((eventIdentifier: string, status: ReviewStatus | null): void => {
    if (!settingsReference.current.userName) {
      setIsNameDialogOpen(true);
      return;
    }
    sendReview(eventIdentifier, status);
  }, [sendReview]);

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
        />
      );
    }
    if (selection.kind === "line") return <LinePopup line={linesByIdentifier.get(selection.identifier)} />;
    if (selection.kind === "work") return <WorkPopup work={worksByIdentifier.get(selection.identifier)} />;
    if (selection.kind === "place") return <PlacePopup place={pickedPlace} nearbyCameras={nearbyCameras} onPickCamera={pickCamera} onClear={clearPlace} />;
    return <CameraPopup camera={camerasByIdentifier.get(selection.identifier)} onCopied={notify} />;
    // `now` keeps "hace X min" inside the popup current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selection, alertsByIdentifier, eventsByIdentifier, linesByIdentifier, camerasByIdentifier, isOnline, handleReview, notify, now, pickedPlace, nearbyCameras, pickCamera, clearPlace, worksByIdentifier]);

  // Opens an event from the drawer or a toast: pan there at the current zoom and show its popup with the review buttons.
  const openEvent = useCallback((eventIdentifier: string): void => {
    const trackedEvent: TrackedEvent | undefined = eventsByIdentifier.get(eventIdentifier);
    if (!trackedEvent) return;
    setSelection({ kind: alertsByIdentifier.has(eventIdentifier) ? "alert" : "event", identifier: eventIdentifier });
    setFocusRequest({ coordinates: trackedEvent.coordinates, requestNumber: Date.now(), shouldKeepZoom: true });
    if (isNarrowScreen()) closeRightPanel("alerts");
  }, [eventsByIdentifier, alertsByIdentifier, closeRightPanel]);

  // Opens a work from the "vía pública" drawer: frame the whole affected stretch and show its popup.
  const openWork = useCallback((work: ViaPublicaWork): void => {
    setSelection({ kind: "work", identifier: work.identifier });
    setFocusRequest({ coordinates: work.center, requestNumber: Date.now(), shouldKeepZoom: false, bounds: work.lines.flat() });
    if (isNarrowScreen()) closeRightPanel("viaPublica");
  }, [closeRightPanel]);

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
        sharedState.trackedEvents
          .filter((trackedEvent: TrackedEvent) => trackedEvent.isActive && !seenIdentifiers.has(trackedEvent.identifier))
          .filter((trackedEvent: TrackedEvent) => (trackedEvent.kind === "accident" ? settings.watchAccidents : settings.watchStopped))
          .map((trackedEvent: TrackedEvent) => trackedEvent.identifier),
      ),
    [sharedState.trackedEvents, seenIdentifiers, settings.watchAccidents, settings.watchStopped],
  );

  // While the drawer is open, everything in it counts as read. Only identifiers still in the 24-hour list are kept.
  useEffect(() => {
    if (!isAlertsDrawerOpen || unreadIdentifiers.size === 0) return;
    updateSettings({ seenEventIdentifiers: sharedState.trackedEvents.map((trackedEvent: TrackedEvent) => trackedEvent.identifier) });
  }, [isAlertsDrawerOpen, unreadIdentifiers, sharedState.trackedEvents, updateSettings]);

  const enableBrowserNotifications = async (): Promise<void> => {
    const permission: NotificationPermission = "Notification" in window ? await Notification.requestPermission() : "denied";
    updateSettings({ browserNotifications: permission === "granted" });
    if (permission !== "granted") notify("El navegador no permitió los avisos", false);
  };

  const fitMap = (): void => {
    if (!map) return;
    const coordinates: LatitudeLongitude[] = [
      ...(settings.showCameras ? cameras.map((camera: CameraFeature) => camera.coordinates) : []),
      ...(settings.showWaze ? (sharedState.wazeSnapshot?.alerts ?? []).map((alert: WazeAlertFeature) => alert.coordinates) : []),
    ];
    fitMapToContent(map, coordinates);
  };

  const wazeStatus: LoadStatus = sharedState.wazeSnapshot
    ? sharedState.wazeSnapshot.errorMessage
      ? { message: `error (${sharedState.wazeSnapshot.errorMessage})`, isError: true }
      : { message: `${sharedState.wazeSnapshot.alerts.length} alertas · ${formatClockTime(sharedState.wazeSnapshot.fetchedAt)}`, isError: false }
    : { message: isOnline ? "Cargando…" : "esperando al servidor", isError: sharedState.connectionState === "offline" };

  // `drawer-wide` widens the right drawer for the travel-times table (theme.css moves the map edge with it).
  const shellClasses: string = ["app-shell", isSidebarOpen ? "has-sidebar" : "", rightPanel ? "has-drawer" : "", isTravelTimesOpen ? "drawer-wide" : ""].join(" ");

  return (
    <div className={shellClasses}>
      <TopBar
        cameras={cameras}
        trackedEvents={sharedState.trackedEvents}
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
        wazeSnapshot={sharedState.wazeSnapshot}
        trackedEvents={sharedState.trackedEvents}
        cameras={cameras}
        pickedPlace={pickedPlace}
        viaPublicaWorks={viaPublica.works}
        showCameras={settings.showCameras}
        showWaze={settings.showWaze}
        baseMapName={settings.baseMapName}
        initialView={settings.mapView}
        selection={selection}
        selectionCoordinates={selectionCoordinates}
        popupContent={popupContent}
        focusRequest={focusRequest}
        onSelect={setSelection}
        onViewChange={persistMapView}
        onMapReady={setMap}
      />

      <Sidebar
        isOpen={isSidebarOpen}
        settings={settings}
        updateSettings={updateSettings}
        cameraCount={cameras.length}
        wazeAlertCount={sharedState.wazeSnapshot?.alerts.length ?? 0}
        cameraStatus={cameraStatus}
        wazeStatus={wazeStatus}
        busSession={busSession}
        isTravelTimesOpen={isTravelTimesOpen}
        onToggleTravelTimes={() => toggleRightPanel("travelTimes")}
        viaPublicaCount={viaPublica.works.length}
        isViaPublicaOpen={isViaPublicaOpen}
        onSetViaPublicaLayer={setViaPublicaLayer}
        onToggleViaPublica={() => toggleRightPanel("viaPublica")}
        onFitMap={fitMap}
        onClose={() => setIsSidebarOpen(false)}
      />

      <AlertsDrawer
        isOpen={isAlertsDrawerOpen}
        trackedEvents={sharedState.trackedEvents}
        unreadIdentifiers={unreadIdentifiers}
        connectionState={sharedState.connectionState}
        onlineUserNames={sharedState.onlineUserNames}
        settings={settings}
        updateSettings={updateSettings}
        onClose={() => closeRightPanel("alerts")}
        onOpenEvent={(trackedEvent: TrackedEvent) => openEvent(trackedEvent.identifier)}
        onEnableBrowserNotifications={() => void enableBrowserNotifications()}
        now={now}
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
        {toasts.map((toast: Toast) => (
          <button
            key={toast.toastIdentifier}
            className="toast"
            onClick={() => {
              setToasts((previous: Toast[]) => previous.filter((item: Toast) => item.toastIdentifier !== toast.toastIdentifier));
              if (toast.eventIdentifier) openEvent(toast.eventIdentifier);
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
          initialName={settings.userName}
          canCancel={Boolean(settings.userName)}
          onSave={(userName: string) => {
            updateSettings({ userName });
            setIsNameDialogOpen(false);
          }}
          onCancel={() => setIsNameDialogOpen(false)}
        />
      )}
    </div>
  );
}
