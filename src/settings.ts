// Per-browser preferences (name, base map, layer switches, notification choices), saved in localStorage.
// These are personal conveniences only; everything shared between users lives on the server.
// `usePersistentSettings` is used once in src/App.tsx, which passes values and setters down to the panels.

import type { CameraBus } from "./busCameras/busCameraApi";
import { useCallback, useState } from "react";
import type { ViaPublicaState } from "./viaPublica/viaPublica";
import type { WazeAreaPreset } from "./waze/wazeArea";
import { DEFAULT_SLOW_TRAFFIC_LEVELS } from "./waze/useSlowTrafficNotices";
import { DEFAULT_HIDDEN_WAZE_KINDS } from "./waze/wazeKinds";

export interface UserSettings {
  // What other operators see ("Micaella Pérez"): first name and last name joined.
  userName: string;
  // Asked separately by NameDialog; the first name alone fills "Recibe" and "Registra" in copied rows.
  firstName: string;
  lastName: string;
  baseMapName: string;
  isDarkMode: boolean;
  // Temporary festive skin (src/styles/navidad.css); independent of the light/dark choice.
  isFestiveMode: boolean;
  mapView: [number, number, number] | null;
  showCameras: boolean;
  // "Ocultar con el mapa alejado al máximo" (on by default): no camera pins at the farthest zoom (MapView.tsx).
  hideCamerasWhenFarthest: boolean;
  showWaze: boolean;
  // "Actividad en vía pública" layer and the drawer's choices (src/components/ViaPublicaDrawer.tsx).
  showViaPublica: boolean;
  viaPublicaStates: ViaPublicaState[];
  viaPublicaKind: string;
  // Which Waze reports count (src/waze/wazeArea.ts), set in the sidebar's "Waze" section.
  wazeArea: WazeAreaPreset;
  hideWazeRoutes: boolean;
  // Kinds of Waze report not drawn on the map ("Qué mostrar", src/waze/wazeKinds.ts). Baches, peligros and clima by default.
  wazeHiddenKinds: string[];
  // "Combinar reportes similares": several reports of one incident show as one (src/waze/eventGroups.ts).
  combineSimilarReports: boolean;
  // "Avisar demoras": the Waze levels, 1 to 5, that bring a notice (src/waze/useSlowTrafficNotices.ts). Only 4 by default;
  // with none, no demora is announced.
  slowTrafficLevels: number[];
  // "Solo calles con ómnibus" (on by default): demoras notify only on streets with bus routes (src/waze/useBusStreetNotices.ts).
  slowTrafficBusStreetsOnly: boolean;
  // Folded sections of the notifications drawer under "Todo" (AlertsDrawer.tsx); all open at first.
  collapsedDrawerSections: string[];
  // Switch rows of the sidebar whose options are open (by switch key, see SwitchWithOptions in Sidebar.tsx).
  openSwitchOptions: string[];
  // "Sensores Acyclica" layer: every sensor while on; down sensors are shown and announced either way.
  showSensors: boolean;
  // "Semáforos" map layer. On by default. Its notifications (src/trafficLights/useTrafficLightReports.ts) arrive either way.
  showTrafficLights: boolean;
  // "Controladores Omnia": also draw the controllers in "On" (green). The ones out of "On" are always drawn and
  // announced, switch or not, whenever the CGM Conector can read Omnia (src/controllers/useControllerStatus.ts).
  watchControllers: boolean;
  // "Mantener controladores fuera de On" (on by default): with the Omnia switch off, the controllers out of "On" are still
  // drawn and announced. Off, they are hidden and silent until the switch is on.
  keepDownControllers: boolean;
  // "UTE": urban zones coloured by UTE's outage level (src/ute/useUteOutages.ts).
  showUte: boolean;
  // "Líneas de transporte" layer: the IMM's bus routes drawn over the map (WMS from the intranet GeoServer).
  showTransportLines: boolean;
  // "Mantener zonas rojas" (on by default): with the UTE switch off, the red zones (10 % or more without power)
  // still show and are still announced.
  keepUteRedZones: boolean;
  // "Mantener sensores en rojo" (on by default): with the "Sensores Acyclica" switch off, the down sensors still
  // show and are still announced. Off: nothing from Acyclica shows or announces while the switch is off.
  keepDownSensors: boolean;
  // Sidebar sections the operator folded (by section key).
  collapsedSections: string[];
  // "Buses OTTO" in the sidebar: the buses that carry a camera, and their drawer. The two options under it are
  // independent: draw every connected bus, and draw the ones on their way to the selected incident.
  showCameraBuses: boolean;
  // "Ingresar solo con una cuenta compartida" (on by default): the map signs in to OTTO by itself (src/busCameras/ottoAccounts.ts).
  usesSharedOttoAccounts: boolean;
  showAllCameraBuses: boolean;
  showApproachingCameraBuses: boolean;
  // Whether a camera bus on its way to an incident that nobody marked is announced (src/busCameras/useBusNotices.ts).
  notifyApproachingCameraBuses: boolean;
  // The same for a controller that is down, until somebody marks it "Encendido" or "Apagado" (src/busCameras/downControllers.ts).
  notifyBusesToDownControllers: boolean;
  // Announce the first video of an incident marked "No ubicable" (src/busCameras/useVideoNotices.ts).
  notifyNotFoundVideos: boolean;
  // Whether the list of what those buses recorded (src/busCameras/useIncidentRecordings.ts) is unfolded in the detail
  // drawer.
  showsRecordingList: boolean;
  // The cameras in the bus cameras drawer, newest first, kept so they can be opened again after closing it or reloading.
  openBusCameras: CameraBus[];
  // Width of the bus cameras drawer, in pixels (dragged by its edge).
  busDrawerWidth: number;
  // Width of the "Reporte de comunicación" drawer, in pixels (dragged by its edge too).
  reportDrawerWidth: number;
  // How many cameras go side by side in the bus cameras drawer.
  busCamerasPerRow: 1 | 2;
  watchAccidents: boolean;
  watchStopped: boolean;
  playSound: boolean;
  browserNotifications: boolean;
  seenEventIdentifiers: string[];
  // Set once the "Papel" base map was introduced to this browser (see loadSettings).
  hasSeenPaperMap: boolean;
  // Set once the traffic-light layer was switched on by default in this browser (see loadSettings).
  hasSeenTrafficLightLayer: boolean;
  // Where the details of a clicked map item show: the side drawer (default) or a floating popup on the map.
  detailStyle: "drawer" | "popup";
  // When the OTTO update announcement was closed in this browser (OttoUpdateDialog), which is also the time of the
  // reminder in "Recientes"; 0 until then.
  ottoUpdateSeenAt: number;
  // When this browser saw the message about marking incidents that are gone (KeepTrafficUpdatedDialog.tsx); 0 until then.
  keepTrafficUpdatedSeenAt: number;
  // Set once this browser's sidebar sections were folded to the default of only "Capas" open.
  hasFoldedSections: boolean;
  // Set once peligros and clima were hidden by default in this browser (see loadSettings).
  hasHiddenHazardsAndWeather: boolean;
  // Set once level 4 replaced level 5 as the one that notifies by default in this browser (see loadSettings).
  hasLevelFourNotices: boolean;
}

const STORAGE_KEY: string = "cgm-map-settings-v2";

// Only "Capas" starts open.
const DEFAULT_COLLAPSED_SECTIONS: string[] = ["waze", "tools", "view"];

const DEFAULT_SETTINGS: UserSettings = {
  userName: "",
  firstName: "",
  lastName: "",
  baseMapName: "Papel",
  // Light (white) theme by default; dark is a choice in the sidebar.
  isDarkMode: false,
  isFestiveMode: false,
  mapView: null,
  showCameras: true,
  hideCamerasWhenFarthest: true,
  showWaze: true,
  showViaPublica: false,
  viaPublicaStates: ["ENCURSO"],
  viaPublicaKind: "TODOS_SINENTARIMADO",
  wazeArea: "cameras",
  hideWazeRoutes: true,
  wazeHiddenKinds: DEFAULT_HIDDEN_WAZE_KINDS,
  combineSimilarReports: true,
  slowTrafficLevels: DEFAULT_SLOW_TRAFFIC_LEVELS,
  slowTrafficBusStreetsOnly: true,
  collapsedDrawerSections: [],
  openSwitchOptions: [],
  showSensors: false,
  showTrafficLights: true,
  watchControllers: false,
  keepDownControllers: true,
  showUte: false,
  showTransportLines: false,
  keepUteRedZones: true,
  keepDownSensors: true,
  collapsedSections: DEFAULT_COLLAPSED_SECTIONS,
  showCameraBuses: false,
  usesSharedOttoAccounts: true,
  showAllCameraBuses: false,
  showApproachingCameraBuses: true,
  notifyApproachingCameraBuses: true,
  notifyBusesToDownControllers: true,
  notifyNotFoundVideos: true,
  showsRecordingList: false,
  openBusCameras: [],
  busDrawerWidth: 380,
  reportDrawerWidth: 720,
  busCamerasPerRow: 1,
  watchAccidents: true,
  watchStopped: true,
  playSound: false,
  browserNotifications: false,
  seenEventIdentifiers: [],
  hasSeenPaperMap: true,
  hasSeenTrafficLightLayer: true,
  detailStyle: "drawer",
  hasFoldedSections: true,
  hasHiddenHazardsAndWeather: true,
  hasLevelFourNotices: true,
  ottoUpdateSeenAt: 0,
  keepTrafficUpdatedSeenAt: 0,
};

// Reads the saved settings, falling back to defaults when storage is empty, blocked or corrupt.
function loadSettings(): UserSettings {
  try {
    const saved: Partial<UserSettings> | null = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved) {
      // Browsers saved before the "Papel" map existed carry the old default; move them to the new one
      // once. Anyone who picks OpenStreetMap again afterwards keeps it, because the flag is then saved.
      if (!saved.hasSeenPaperMap) saved.baseMapName = saved.baseMapName === "OpenStreetMap" ? "Papel" : saved.baseMapName;
      // The same one-time move for the traffic-light layer, which is now on by default.
      if (!saved.hasSeenTrafficLightLayer) saved.showTrafficLights = true;
      if (!saved.hasFoldedSections) saved.collapsedSections = DEFAULT_COLLAPSED_SECTIONS;
      // Once too, for the kinds of Waze report that are now hidden by default.
      if (!saved.hasHiddenHazardsAndWeather) saved.wazeHiddenKinds = [...new Set([...(saved.wazeHiddenKinds ?? DEFAULT_HIDDEN_WAZE_KINDS), "hazard", "weather"])];
      // Level 5 alone was the default until 2.70.0 and is saved in every browser; any other choice was made by the operator.
      if (!saved.hasLevelFourNotices && saved.slowTrafficLevels?.join() === "5") saved.slowTrafficLevels = DEFAULT_SLOW_TRAFFIC_LEVELS;
      return { ...DEFAULT_SETTINGS, ...saved, hasSeenPaperMap: true, hasSeenTrafficLightLayer: true, hasFoldedSections: true, hasHiddenHazardsAndWeather: true, hasLevelFourNotices: true };
    }
  } catch {
    // Private window or blocked storage: use defaults.
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable: settings simply do not persist.
  }
}

export type UpdateSettings = (changes: Partial<UserSettings>) => void;

// Saves the map position straight to storage without touching React state. The map reports a new
// view after every pan and zoom; putting that in state would re-render the whole app each time
// (and could feed back into Leaflet's popup auto-pan). The saved view is only read on the next page load.
export function persistMapView(mapView: [number, number, number]): void {
  saveSettings({ ...loadSettings(), mapView });
}

// React state for the settings that also writes every change to localStorage.
export function usePersistentSettings(): [UserSettings, UpdateSettings] {
  const [settings, setSettings] = useState<UserSettings>(loadSettings);
  const updateSettings: UpdateSettings = useCallback((changes: Partial<UserSettings>) => {
    setSettings((previous: UserSettings) => {
      const next: UserSettings = { ...previous, ...changes };
      // The map view is saved separately by persistMapView, so keep whatever is stored now.
      saveSettings({ ...next, mapView: changes.mapView ?? loadSettings().mapView });
      return next;
    });
  }, []);
  return [settings, updateSettings];
}

// The browser opens six connections at most to the server of the videos.
export const MAXIMUM_OPEN_BUS_CAMERAS: number = 6;
