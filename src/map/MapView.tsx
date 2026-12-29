// The Leaflet map. It owns the Leaflet instance imperatively (Leaflet is not React) and redraws
// three layer groups from props: cameras from My Maps, the Waze feed, and the place picked in the
// address search. Priority events take their ring state from the shared tracked events, so when anyone
// opens an event or marks it "Visto" or "No ubicable", the next poll restyles the pin in every browser.
//
// src/App.tsx renders this component, passes the data from useSharedState and loadCameras, and
// supplies `popupContent`; MapView renders that React content into a single Leaflet popup through a
// portal, so the popup buttons stay live React components. `onMapReady` hands the map to the bus layer.

import { useEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

import type { ControllerMark, ControllerMarks, LatitudeLongitude, TrackedEvent, WazeAlertFeature, WazeLineFeature, WazeSnapshot } from "../../shared/types";
import { iconSvgMarkup } from "../icons";
import type { CameraFeature } from "./parseKml";
import { isWazeTrafficLightFault } from "../trafficLights/incidentSources";
import { OverlapFan, type FanPin } from "./overlapFan";
import { HoverSpread } from "./hoverSpread";
import { SENSOR_COLORS, TRAFFIC_LIGHT_COLORS, controllerStatusColor, BASE_MAPS, CAMERA_COLOR, DEFAULT_BASE_MAP, cameraTooltipMarkup, createPinMarker, createControllerMarker, createSensorMarker, createTrafficLightMarker, tooltipMarkup, type BaseMap, type PinRingState} from "./mapLayers";
import { copyPlainText, describeEvent, firstNameOf, formatClockTime, formatTimeAgo } from "../format";
import { findStreetName } from "../geocoding/streetLookup";
import type { AcyclicaSensor } from "../sensors/useSensorStatus";
import type { OmniaController } from "../controllers/useControllerStatus";
import { CONTROLLER_MARK_LABELS } from "../controllers/controllerMarks";
import type { TrafficLightGroup } from "../trafficLights/useTrafficLightReports";
import type { ResolvedPlace } from "../geocoding/ideUruguay";
import { summarizeDescription, type ViaPublicaWork } from "../viaPublica/viaPublica";
import { TRANSPORT_WMS_LAYER, TRANSPORT_WMS_URL, transportInfoUrl } from "../transport/transportLines";
import { OWN_POINT_COLOR, OWN_POINT_ICON, type OwnPoint } from "../busCameras/ownPoints";
import { UTE_LEVEL_COLORS, UTE_LEVEL_LABELS, type UteZone } from "../ute/useUteOutages";

// What the user clicked. `event` is a tracked event opened from the drawer history (it may no longer be in the feed).
export type MapSelection =
  | { kind: "alert"; identifier: string }
  | { kind: "event"; identifier: string }
  | { kind: "line"; identifier: string }
  | { kind: "camera"; identifier: string }
  | { kind: "place"; identifier: string }
  // A point the operator added to follow the buses that pass by (src/busCameras/ownPoints.ts).
  | { kind: "ownPoint"; identifier: string }
  // A street work or closure from the "Actividad en vía pública" layer.
  | { kind: "work"; identifier: string }
  // An Acyclica sensor; the identifier is its device number.
  | { kind: "sensor"; identifier: string }
  // An Omnia traffic-light controller in alarm; the identifier is Omnia's controller id.
  | { kind: "controller"; identifier: string }
  // A corner with traffic-light reports (TrafficLightGroup.identifier).
  | { kind: "trafficLight"; identifier: string }
  // The bus routes under a click on the "Líneas de transporte" layer (TransportHit in src/transport/transportLines.ts).
  | { kind: "transport"; identifier: string };

// A request from outside the map (drawer row, toast, camera search) to move to a place. `requestNumber`
// makes repeated requests distinct. `shouldKeepZoom` pans at the operator's current zoom instead of zooming in;
// events opened from a notification or the drawer use it, the camera search zooms in to find the camera.
export interface FocusRequest {
  coordinates: LatitudeLongitude;
  requestNumber: number;
  shouldKeepZoom: boolean;
  // When given (a whole street from the address search), the map frames all these points instead.
  bounds?: LatitudeLongitude[];
}

interface MapViewProps {
  wazeSnapshot: WazeSnapshot | null;
  trackedEvents: TrackedEvent[];
  // Accidents and stopped vehicles that ended a short while ago (selectEndedIncidents).
  endedIncidents: TrackedEvent[];
  cameras: CameraFeature[];
  // The place picked in the address search, drawn as a pin (and the street line for a whole street).
  pickedPlace: ResolvedPlace | null;
  // The points the operator added. The right-click popup offers to add one with `canAddOwnPoint`.
  ownPoints: OwnPoint[];
  canAddOwnPoint: boolean;
  onAddOwnPoint: (coordinates: LatitudeLongitude, streetName: string) => void;
  // Shows a short message, such as "Copiado: Avenida Italia".
  onNotify: (message: string, isOk: boolean) => void;
  // "Actividad en vía pública" works (empty while the layer is off), from useViaPublica.
  viaPublicaWorks: ViaPublicaWork[];
  // Acyclica sensors (useSensorStatus). Down sensors are drawn with `showSensors` off when `keepDownSensors` is on.
  sensors: AcyclicaSensor[];
  showSensors: boolean;
  // "Mantener sensores en rojo": with `showSensors` off, still draw the down ones.
  keepDownSensors: boolean;
  // Omnia controllers (useControllerStatus). The ones out of "On" are always drawn; the ones in "On" only with
  // `showAllControllers` (the "Controladores Omnia" switch).
  controllers: OmniaController[];
  // Operators' On / Off / opened marks (useSharedState), drawn as a ring around the controller.
  controllerMarks: ControllerMarks;
  showAllControllers: boolean;
  // "Reubicar": a draggable point where the operator drags an incident to its true place; `onRelocationMove` reports the drop.
  relocation: { identifier: string; coordinates: LatitudeLongitude } | null;
  onRelocationMove: (coordinates: LatitudeLongitude) => void;
  // "Mantener controladores fuera de On": with `showAllControllers` off, still draw the ones out of "On".
  keepDownControllers: boolean;
  // UTE outage zones (useUteOutages; empty while neither UTE switch is on). Every zone in UTE's colours with
  // `showUte`; otherwise only the red ones (the "Mantener zonas rojas" option).
  uteZones: UteZone[];
  showUte: boolean;
  // "Líneas de transporte": the IMM's bus routes as a WMS image layer under every line and pin.
  showTransportLines: boolean;
  // A click on empty map while "Líneas de transporte" is on: where, and the GetFeatureInfo address to ask.
  onTransportClick: (coordinates: LatitudeLongitude, infoUrl: string) => void;
  // Traffic-light reports per corner (useTrafficLightReports); empty while the "Semáforos" switch is off.
  trafficLightGroups: TrafficLightGroup[];
  showCameras: boolean;
  // With `showCameras` on, still hide the cameras while the map is zoomed out as far as it goes.
  hideCamerasWhenFarthest: boolean;
  showWaze: boolean;
  baseMapName: string;
  initialView: [number, number, number] | null;
  selection: MapSelection | null;
  selectionCoordinates: LatitudeLongitude | null;
  popupContent: ReactNode;
  // Drawer style only (no popup): the selected point, ringed on the map and kept in view.
  highlightCoordinates: LatitudeLongitude | null;
  focusRequest: FocusRequest | null;
  onSelect: (selection: MapSelection | null) => void;
  // A camera pin was clicked: App copies its name (the hover card already shows everything the popup would).
  onCameraClick: (camera: CameraFeature) => void;
  onViewChange: (view: [number, number, number]) => void;
  onMapReady: (map: L.Map | null) => void;
}

const TRANSPORT_PANE_NAME: string = "transportPane";

const MONTEVIDEO_CENTER: [number, number, number] = [-34.88, -56.16, 12];

// The map never leaves Montevideo: panning stops at this box, and zooming out stops at the first zoom level
// where the view still fits inside the box (so nothing outside it is ever on screen). `lockToMontevideo`
// recalculates that level whenever the map changes size, for example when a side panel opens or closes.
const MONTEVIDEO_BOUNDS: L.LatLngBounds = L.latLngBounds([-34.95, -56.40], [-34.72, -56.02]);

function lockToMontevideo(leafletMap: L.Map): void {
  // getBoundsZoom(..., true) is the lowest zoom at which the view lies entirely inside the box.
  leafletMap.setMinZoom(Math.ceil(leafletMap.getBoundsZoom(MONTEVIDEO_BOUNDS, true)));
}

// How much detail the context layers show at a zoom level. theme.css reads the class on the map container:
// far away, cameras and regular Waze reports shrink to small dots and traffic lines go thin and pale, so the
// accidents and stopped vehicles (which never shrink) are what the eye finds first; close up, everything is full size.
type DetailLevel = "detail-far" | "detail-mid" | "detail-near";
const DETAIL_LEVELS: DetailLevel[] = ["detail-far", "detail-mid", "detail-near"];
function detailLevelForZoom(zoom: number): DetailLevel {
  if (zoom <= 13) return "detail-far";
  if (zoom <= 15) return "detail-mid";
  return "detail-near";
}

// The invisible wide line over a thin one, which takes the mouse for it: the thin one is hard to hit. While the mouse is on
// it the visible line is thicker and solid (`is-hovered` in theme.css).
const HIT_LINE_WEIGHT: number = 20;
function createHitLine(coordinates: LatitudeLongitude[], visibleLine: L.Polyline): L.Polyline {
  const setHovered = (isHovered: boolean): void => {
    visibleLine.getElement()?.classList.toggle("is-hovered", isHovered);
  };
  return L.polyline(coordinates, { weight: HIT_LINE_WEIGHT, opacity: 0, lineCap: "round" })
    .on("mouseover", () => setHovered(true))
    .on("mouseout", () => setHovered(false));
}

// What a right click on the map shows. `onAddPoint` is null where the buses cannot be followed.
function createStreetPopupContent(onAddPoint: (() => void) | null): HTMLElement {
  const content: HTMLElement = document.createElement("div");
  content.className = "popup street-popup";
  content.innerHTML = `<div class="popup-head"><span class="event-badge" style="--pin-color:#121212">${iconSvgMarkup("map-pin", 16, 2)}</span><div><div class="eyebrow">Calle más cercana</div><div class="popup-title">Buscando calle…</div></div></div>`;
  if (!onAddPoint) return content;
  const button: HTMLButtonElement = document.createElement("button");
  button.type = "button";
  button.className = "button full";
  button.title = "Agrega un punto que solo se ve en esta computadora";
  button.innerHTML = `${iconSvgMarkup(OWN_POINT_ICON, 16, 2)} Avisarme de buses acá`;
  button.addEventListener("click", onAddPoint);
  content.append(button);
  return content;
}

// The copy icon beside the street name, like the one beside the name of a controller (PopupHeader in
// src/components/FeaturePopup.tsx). `onCopied` shows the usual message.
function createCopyNameButton(streetName: string, onCopied: (message: string, isOk: boolean) => void): HTMLButtonElement {
  const button: HTMLButtonElement = document.createElement("button");
  button.type = "button";
  button.className = "popup-copy-name";
  button.title = `Copiar calle: ${streetName}`;
  button.setAttribute("aria-label", "Copiar calle");
  button.innerHTML = iconSvgMarkup("copy", 13, 2);
  button.addEventListener("click", async () => {
    const isCopied: boolean = await copyPlainText(streetName);
    onCopied(isCopied ? `Copiado: ${streetName}` : "No se pudo copiar", isCopied);
  });
  return button;
}

export function MapView(props: MapViewProps): ReactElement {
  const containerReference = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const cameraGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const wazeGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const placeGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const ownPointGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  // Read by the right click, whose handler is set once.
  const onAddOwnPointReference = useRef(props.onAddOwnPoint);
  onAddOwnPointReference.current = props.onAddOwnPoint;
  const onNotifyReference = useRef(props.onNotify);
  onNotifyReference.current = props.onNotify;
  const canAddOwnPointReference = useRef<boolean>(props.canAddOwnPoint);
  canAddOwnPointReference.current = props.canAddOwnPoint;
  const viaPublicaGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const sensorGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const trafficLightGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const controllerGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const uteGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  // Bubble effect for important pins on top of each other (src/map/overlapFan.ts); made with the map.
  const overlapFanReference = useRef<OverlapFan | null>(null);
  // The same for the cameras and the ordinary reports, which spread on hover (src/map/hoverSpread.ts).
  const hoverSpreadReference = useRef<HoverSpread | null>(null);
  const popupContainer: HTMLDivElement = useMemo(() => document.createElement("div"), []);
  const popupReference = useRef<L.Popup | null>(null);
  // Callbacks change on every App render; refs let the Leaflet handlers always call the latest one.
  const onSelectReference = useRef(props.onSelect);
  onSelectReference.current = props.onSelect;
  const onCameraClickReference = useRef(props.onCameraClick);
  onCameraClickReference.current = props.onCameraClick;
  const onTransportClickReference = useRef(props.onTransportClick);
  onTransportClickReference.current = props.onTransportClick;
  const onViewChangeReference = useRef(props.onViewChange);
  onViewChangeReference.current = props.onViewChange;

  // Creates the Leaflet map once and tears it down on unmount.
  useEffect(() => {
    if (!containerReference.current) return;
    const [latitude, longitude, zoom] = props.initialView ?? MONTEVIDEO_CENTER;
    const leafletMap: L.Map = L.map(containerReference.current, {
      zoomControl: false,
      maxBounds: MONTEVIDEO_BOUNDS,
      // 1 = a hard edge: dragging cannot pull the map past the box at all.
      maxBoundsViscosity: 1,
    }).setView([latitude, longitude], zoom);
    lockToMontevideo(leafletMap);
    L.control.zoom({ position: "bottomright" }).addTo(leafletMap);
    // UTE zones go first of all: large areas under every line and pin.
    uteGroupReference.current.addTo(leafletMap);
    // Works go first so cameras and Waze pins stay clickable above the lines.
    viaPublicaGroupReference.current.addTo(leafletMap);
    cameraGroupReference.current.addTo(leafletMap);
    sensorGroupReference.current.addTo(leafletMap);
    trafficLightGroupReference.current.addTo(leafletMap);
    controllerGroupReference.current.addTo(leafletMap);
    wazeGroupReference.current.addTo(leafletMap);
    placeGroupReference.current.addTo(leafletMap);
    ownPointGroupReference.current.addTo(leafletMap);
    overlapFanReference.current = new OverlapFan(leafletMap);
    hoverSpreadReference.current = new HoverSpread(leafletMap);
    const container: HTMLElement = leafletMap.getContainer();
    const applyDetailLevel = (): void => {
      const level: DetailLevel = detailLevelForZoom(leafletMap.getZoom());
      DETAIL_LEVELS.forEach((candidate: DetailLevel) => container.classList.toggle(candidate, candidate === level));
    };
    applyDetailLevel();
    leafletMap.on("zoomend", applyDetailLevel);
    // `is-farthest` marks the farthest zoom, where theme.css hides the cameras. That zoom also changes when the map
    // gets wider (lockToMontevideo), which Leaflet tells with "zoomlevelschange".
    const markFarthestZoom = (): void => {
      container.classList.toggle("is-farthest", leafletMap.getZoom() <= leafletMap.getMinZoom());
    };
    markFarthestZoom();
    leafletMap.on("zoomend zoomlevelschange", markFarthestZoom);
    leafletMap.on("moveend", () => {
      const center: L.LatLng = leafletMap.getCenter();
      onViewChangeReference.current([center.lat, center.lng, leafletMap.getZoom()]);
    });
    popupReference.current = L.popup({ maxWidth: 340, minWidth: 260, autoPanPadding: [40, 40], className: "map-popup" }).setContent(popupContainer);
    leafletMap.on("popupclose", (popupEvent: L.PopupEvent) => {
      if (popupEvent.popup === popupReference.current) onSelectReference.current(null);
    });
    // Right click anywhere: the name of the nearest street (IDE Uruguay, see streetLookup.ts) and the button that adds a
    // point there. It looks like the popups of the pins.
    const streetPopup: L.Popup = L.popup({ autoPanPadding: [40, 40], maxWidth: 340, minWidth: 260, className: "map-popup", offset: [0, -4] });
    let streetRequestNumber: number = 0;
    leafletMap.on("contextmenu", (mouseEvent: L.LeafletMouseEvent) => {
      const requestNumber: number = ++streetRequestNumber;
      const coordinates: LatitudeLongitude = [mouseEvent.latlng.lat, mouseEvent.latlng.lng];
      let foundStreetName: string = "";
      const addPoint = (): void => {
        leafletMap.closePopup(streetPopup);
        onAddOwnPointReference.current(coordinates, foundStreetName);
      };
      const content: HTMLElement = createStreetPopupContent(canAddOwnPointReference.current ? addPoint : null);
      const showName = (text: string): void => {
        if (requestNumber === streetRequestNumber) content.querySelector(".popup-title")!.textContent = text;
      };
      streetPopup.setLatLng(mouseEvent.latlng).setContent(content).openOn(leafletMap);
      findStreetName(coordinates)
        .then((streetName: string) => {
          foundStreetName = streetName;
          showName(streetName || "Sin calle cercana");
          if (streetName) content.querySelector(".popup-title")!.append(createCopyNameButton(streetName, (message: string, isOk: boolean) => onNotifyReference.current(message, isOk)));
        })
        .catch(() => showName("No se pudo buscar la calle"));
    });
    setMap(leafletMap);
    // React StrictMode and hot reload mount this twice; clearing the state stops other effects
    // (and the bus layer) from touching a map that was already removed.
    return () => {
      setMap(null);
      leafletMap.remove();
    };
    // The map is created once; later prop changes are applied by the effects below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Tell App about the current map (or null while it is being recreated).
  const onMapReadyReference = useRef(props.onMapReady);
  onMapReadyReference.current = props.onMapReady;
  useEffect(() => {
    onMapReadyReference.current(map);
  }, [map]);

  // Base map switch.
  useEffect(() => {
    if (!map) return;
    const baseMap: BaseMap = BASE_MAPS[props.baseMapName] ?? BASE_MAPS[DEFAULT_BASE_MAP];
    const tileOptions: L.TileLayerOptions = { maxZoom: 19, maxNativeZoom: baseMap.maxNativeZoom };
    const tileLayers: L.TileLayer[] = [
      L.tileLayer(baseMap.tileUrl, { ...tileOptions, attribution: baseMap.attribution, className: baseMap.className }),
    ];
    if (baseMap.labelsUrl) tileLayers.push(L.tileLayer(baseMap.labelsUrl, tileOptions));
    tileLayers.forEach((tileLayer: L.TileLayer) => tileLayer.addTo(map));
    return () => {
      tileLayers.forEach((tileLayer: L.TileLayer) => map.removeLayer(tileLayer));
    };
  }, [map, props.baseMapName]);

  // Leaflet must re-measure when the side panels open or close around it.
  useEffect(() => {
    if (!map || !containerReference.current) return;
    const resizeObserver: ResizeObserver = new ResizeObserver(() => {
      map.invalidateSize();
      lockToMontevideo(map);
    });
    resizeObserver.observe(containerReference.current);
    return () => resizeObserver.disconnect();
  }, [map]);

  // Cameras: redrawn when the list or the switch change. (Searching no longer hides pins: the top-bar
  // search lists matches in its dropdown instead, see src/components/GlobalSearch.tsx.)
  useEffect(() => {
    const cameraGroup: L.LayerGroup = cameraGroupReference.current;
    cameraGroup.clearLayers();
    const markers: L.Marker[] = [];
    if (!props.showCameras) {
      hoverSpreadReference.current?.registerPins("cameras", markers);
      return;
    }
    props.cameras.forEach((camera: CameraFeature) => {
        const marker: L.Marker = createPinMarker(camera.coordinates, "cctv", CAMERA_COLOR, "camera");
        // Hovering shows the whole camera card; clicking copies the name for the video system.
        marker.bindTooltip(cameraTooltipMarkup(camera), { direction: "top", offset: [0, -14], className: "rich-tooltip" });
        marker.on("click", () => onCameraClickReference.current(camera));
        cameraGroup.addLayer(marker);
        markers.push(marker);
      });
    hoverSpreadReference.current?.registerPins("cameras", markers);
  }, [props.cameras, props.showCameras]);

  // "Ocultar con el mapa alejado al máximo": theme.css hides the cameras while this class and `is-farthest` are both on.
  useEffect(() => {
    map?.getContainer().classList.toggle("hides-cameras-farthest", props.hideCamerasWhenFarthest);
  }, [map, props.hideCamerasWhenFarthest]);

  // "Actividad en vía pública": one coloured line per affected block (colour = kind of closure, see
  // src/viaPublica/viaPublica.ts). Lines are drawn thick with a wide invisible hit area so short blocks are easy to hover.
  useEffect(() => {
    const viaPublicaGroup: L.LayerGroup = viaPublicaGroupReference.current;
    viaPublicaGroup.clearLayers();
    props.viaPublicaWorks.forEach((work: ViaPublicaWork) => {
      const tooltip: string = tooltipMarkup(work.streets, [work.kindLabel, work.dateText].filter(Boolean).join(" · ") + (work.description ? ` — ${summarizeDescription(work.description, 120)}` : ""));
      work.lines.forEach((line: LatitudeLongitude[]) => {
        const visibleLine: L.Polyline = L.polyline(line, {
          color: work.color,
          weight: 5,
          opacity: 0.85,
          lineCap: "round",
          className: "via-publica-line",
          dashArray: work.stateCode === "PROXIMO" ? "2 8" : undefined,
          interactive: false,
        });
        const hitLine: L.Polyline = createHitLine(line, visibleLine);
        hitLine.bindTooltip(tooltip, { sticky: true, className: "rich-tooltip" });
        hitLine.on("click", () => onSelectReference.current({ kind: "work", identifier: work.identifier }));
        viaPublicaGroup.addLayer(visibleLine);
        viaPublicaGroup.addLayer(hitLine);
      });
    });
  }, [props.viaPublicaWorks]);

  // UTE outage zones, drawn like UTE's own map: a thin grey outline and the level colour at 40 % (white at 10 %
  // for zones without cuts). Red zones get a stronger red outline so they stand out under the pins. Hovering
  // shows UTE's numbers for the zone.
  useEffect(() => {
    const uteGroup: L.LayerGroup = uteGroupReference.current;
    uteGroup.clearLayers();
    props.uteZones.forEach((zone: UteZone) => {
      if (!props.showUte && zone.level !== 5) return;
      const isRed: boolean = zone.level === 5;
      const polygon: L.Polygon = L.polygon(zone.rings, {
        color: isRed ? "#b91c1c" : "#505050",
        weight: isRed ? 2 : 1,
        opacity: isRed ? 0.9 : 0.6,
        fillColor: UTE_LEVEL_COLORS[zone.level],
        fillOpacity: zone.level === 1 ? 0.1 : 0.4,
        className: isRed ? "ute-zone is-red" : "ute-zone",
      });
      const rows: string = [
        ["Sin luz (no programado)", `${zone.unplannedAffected.toLocaleString("es-UY")} de ${zone.totalCustomers.toLocaleString("es-UY")} (${zone.affectedPercent.toFixed(2)} %)`],
        ["Cortes programados", zone.plannedAffected.toLocaleString("es-UY")],
        ["Incidencias en la zona", String(zone.incidents)],
        ["Avisos pendientes", String(zone.pendingNotices)],
      ].map(([label, value]) => `<tr><td>${label}</td><td>${value}</td></tr>`).join("");
      polygon.bindTooltip(
        `<span class="tooltip-eyebrow">UTE · zona urbana</span>${tooltipMarkup(zone.name, UTE_LEVEL_LABELS[zone.level])}<table class="tooltip-table">${rows}</table>`,
        { sticky: true, direction: "top", offset: [0, -10], className: "rich-tooltip" },
      );
      uteGroup.addLayer(polygon);
    });
  }, [props.uteZones, props.showUte]);

  // "Líneas de transporte": the Intendencia's GeoServer draws the bus routes as transparent images. It lives in its
  // own pane, above the base map and below every overlay, and ignores the mouse so pins and lines stay clickable.
  // intranet.imm.gub.uy only resolves inside the IMM network, so outside it the tiles simply do not load.
  useEffect(() => {
    if (!map || !props.showTransportLines) return;
    // A click on a pin or a line is theirs; only a click on the bare map (where the routes are) asks for the routes.
    const handleMapClick = (mouseEvent: L.LeafletMouseEvent): void => {
      const target: EventTarget | null = mouseEvent.originalEvent.target;
      if (target instanceof Element && target.closest(".leaflet-interactive, .leaflet-popup, .leaflet-control")) return;
      onTransportClickReference.current([mouseEvent.latlng.lat, mouseEvent.latlng.lng], transportInfoUrl(map, mouseEvent.containerPoint));
    };
    map.on("click", handleMapClick);
    if (!map.getPane(TRANSPORT_PANE_NAME)) {
      const transportPane: HTMLElement = map.createPane(TRANSPORT_PANE_NAME);
      transportPane.style.zIndex = "250";
      transportPane.style.pointerEvents = "none";
    }
    const transportLayer: L.TileLayer.WMS = L.tileLayer.wms(TRANSPORT_WMS_URL, {
      layers: TRANSPORT_WMS_LAYER,
      format: "image/png",
      transparent: true,
      version: "1.3.0",
      pane: TRANSPORT_PANE_NAME,
      attribution: "© Intendencia de Montevideo",
    });
    transportLayer.addTo(map);
    return () => {
      map.off("click", handleMapClick);
      transportLayer.remove();
    };
  }, [map, props.showTransportLines]);

  // Acyclica sensors (createSensorMarker in mapLayers.ts): green diamonds while working, red blinking diamonds
  // when down (drawn even with the switch off while "Mantener sensores en rojo" is on), grey for the ones known to be out of service for good.
  // Hovering shows the status; clicking opens the sensor popup (SensorPopup, built by App for kind "sensor").
  useEffect(() => {
    const sensorGroup: L.LayerGroup = sensorGroupReference.current;
    sensorGroup.clearLayers();
    // Only down sensors join the bubbles: working ones are many and quiet.
    const fanPins: FanPin[] = [];
    props.sensors.forEach((sensor: AcyclicaSensor) => {
      const isAlarm: boolean = sensor.isDown && !sensor.isIgnored;
      if (!props.showSensors && !(isAlarm && props.keepDownSensors)) return;
      const marker: L.Marker = createSensorMarker(sensor.coordinates, isAlarm ? "down" : sensor.isDown ? "ignored" : "working");
      const statusText: string = sensor.isDown
        ? `${sensor.isIgnored ? "Fuera de servicio" : "Sensor caído"} · último dato ${sensor.lastReport ? formatTimeAgo(sensor.lastReport) : "nunca"}`
        : `Funcionando · último dato ${formatTimeAgo(sensor.lastReport)}`;
      marker.bindTooltip(tooltipMarkup(sensor.name, statusText), { direction: "top", offset: [0, -16], className: "rich-tooltip" });
      marker.on("click", () => onSelectReference.current({ kind: "sensor", identifier: String(sensor.identifier) }));
      sensorGroup.addLayer(marker);
      if (isAlarm) fanPins.push({ marker, color: SENSOR_COLORS.down });
    });
    overlapFanReference.current?.registerPins("sensors", fanPins);
  }, [props.sensors, props.showSensors, props.keepDownSensors]);

  // Omnia controllers in alarm (createControllerMarker in mapLayers.ts): an octagon coloured by the kind of
  // failure. Hovering shows the status; clicking opens ControllerPopup (built by App for kind "controller").
  useEffect(() => {
    const layerGroup: L.LayerGroup = controllerGroupReference.current;
    layerGroup.clearLayers();
    const fanPins: FanPin[] = [];
    props.controllers.forEach((controller: OmniaController) => {
      if (!props.showAllControllers && !(controller.isAlarm && props.keepDownControllers)) return;
      // In "On" (only with the switch on): the small steady green octagon, which never joins a bubble (too many
      // of them; they just overlap like the camera dots). Out of "On": the big blinking octagon, which does.
      const mark: ControllerMark | undefined = props.controllerMarks[controller.identifier];
      const marker: L.Marker = createControllerMarker(controller.coordinates, controller.status, controller.isAlarm, mark?.state);
      const subtext: string = [controller.status, controller.alarmSince ? `desde ${formatTimeAgo(controller.alarmSince)}` : "", mark ? `${CONTROLLER_MARK_LABELS[mark.state]} por ${firstNameOf(mark.userName)}` : ""].filter(Boolean).join(" · ");
      marker.bindTooltip(tooltipMarkup(`Controlador ${controller.shortNumber} · ${controller.intersection}`, subtext), { direction: "top", offset: [0, -18], className: "rich-tooltip" });
      marker.on("click", () => onSelectReference.current({ kind: "controller", identifier: controller.identifier }));
      layerGroup.addLayer(marker);
      if (controller.isAlarm) fanPins.push({ marker, color: controllerStatusColor(controller.status) });
    });
    overlapFanReference.current?.registerPins("controllers", fanPins);
  }, [props.controllers, props.controllerMarks, props.showAllControllers, props.keepDownControllers]);

  // Traffic-light reports (createTrafficLightMarker in mapLayers.ts): one pin per corner, coloured by the state
  // of its newest report. Hovering shows what was reported; clicking opens TrafficLightPopup (kind "trafficLight").
  useEffect(() => {
    const layerGroup: L.LayerGroup = trafficLightGroupReference.current;
    layerGroup.clearLayers();
    const fanPins: FanPin[] = [];
    const now: number = Date.now();
    props.trafficLightGroups.forEach((group: TrafficLightGroup) => {
      const isRecent: boolean = now - group.latestAt < 3 * 3600000;
      const marker: L.Marker = createTrafficLightMarker(group.coordinates, group.statusKind, group.reports.length, group.place.confidence === "doubtful", isRecent);
      const newest = group.reports[0];
      const subtext: string = [newest.reason || "Sin motivo", formatTimeAgo(newest.reportedAt), group.reports.length > 1 ? `${group.reports.length} reportes` : ""].filter(Boolean).join(" · ");
      marker.bindTooltip(tooltipMarkup(`Semáforo · ${group.place.label || newest.locationText}`, subtext), { direction: "top", offset: [0, -18], className: "rich-tooltip" });
      marker.on("click", () => onSelectReference.current({ kind: "trafficLight", identifier: group.identifier }));
      layerGroup.addLayer(marker);
      fanPins.push({ marker, color: TRAFFIC_LIGHT_COLORS[group.statusKind] });
    });
    overlapFanReference.current?.registerPins("trafficLights", fanPins);
  }, [props.trafficLightGroups]);

  // The address search result: the street in teal under a dark pin. Clicking the pin reopens its popup.
  useEffect(() => {
    const placeGroup: L.LayerGroup = placeGroupReference.current;
    placeGroup.clearLayers();
    const place: ResolvedPlace | null = props.pickedPlace;
    if (!place) return;
    place.streetLines.forEach((streetLine: LatitudeLongitude[]) => {
      placeGroup.addLayer(L.polyline(streetLine, { color: "#38adc2", weight: 7, opacity: 0.55, lineCap: "round", interactive: false }));
    });
    const marker: L.Marker = createPinMarker(place.coordinates, place.streetLines.length ? "route" : "map-pin", "#121212", "place");
    marker.bindTooltip(place.title, { direction: "top", offset: [0, -14] });
    marker.on("click", () => onSelectReference.current({ kind: "place", identifier: "place" }));
    placeGroup.addLayer(marker);
  }, [props.pickedPlace]);

  // The points the operator added, each with a click that opens its buses and videos.
  useEffect(() => {
    const ownPointGroup: L.LayerGroup = ownPointGroupReference.current;
    ownPointGroup.clearLayers();
    props.ownPoints.forEach((point: OwnPoint) => {
      const marker: L.Marker = createPinMarker(point.coordinates, OWN_POINT_ICON, OWN_POINT_COLOR, "own");
      marker.bindTooltip(tooltipMarkup(point.street ? `Mi punto · ${point.street}` : "Mi punto", "Avisa cuando se acerca un bus OTTO"), { direction: "top", offset: [0, -14], className: "rich-tooltip" });
      marker.on("click", () => onSelectReference.current({ kind: "ownPoint", identifier: point.identifier }));
      ownPointGroup.addLayer(marker);
    });
  }, [props.ownPoints]);

  // Ring state per event, so priority pins can show it: a review decision wins, then "viewed" when anyone
  // opened the popup, otherwise null (blinking).
  // The shared state is polled every few seconds and gives a new `trackedEvents` array each time, but the ring
  // states rarely change. The map is rebuilt only when its content changes (compared as text), because a new
  // map makes the Waze effect below redraw every line and pin on the map.
  const ringStateSignature: string = props.trackedEvents
    .map((trackedEvent: TrackedEvent) => `${trackedEvent.identifier}:${trackedEvent.review?.status ?? ((trackedEvent.viewers ?? []).length > 0 ? "viewed" : "")}`)
    .join("|");
  const ringStateByIdentifier: Map<string, PinRingState> = useMemo(
    () =>
      new Map(
        props.trackedEvents.map((trackedEvent: TrackedEvent): [string, PinRingState] => [
          trackedEvent.identifier,
          trackedEvent.review?.status ?? ((trackedEvent.viewers ?? []).length > 0 ? "viewed" : null),
        ]),
      ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [ringStateSignature],
  );

  // Waze: lines underneath, regular reports above, accidents and stopped vehicles on top.
  useEffect(() => {
    const wazeGroup: L.LayerGroup = wazeGroupReference.current;
    wazeGroup.clearLayers();
    // Accidents, stopped vehicles and traffic-light faults join the bubbles; ordinary reports do not.
    const fanPins: FanPin[] = [];
    const reportMarkers: L.Marker[] = [];
    if (!props.showWaze || !props.wazeSnapshot) {
      hoverSpreadReference.current?.registerPins("waze", reportMarkers);
      overlapFanReference.current?.registerPins("waze", fanPins);
      return;
    }
    props.wazeSnapshot.lines.forEach((line: WazeLineFeature) => {
      // Irregularities are dashed so they never read as a jam level colour.
      const polyline: L.Polyline = L.polyline(line.coordinates, {
        color: line.color,
        weight: 4,
        opacity: 0.8,
        lineCap: "round",
        // theme.css thins and fades these when zoomed out (see DetailLevel).
        className: "waze-line",
        dashArray: line.layer === "irregularities" ? "6 8" : undefined,
        interactive: false,
      });
      const hitLine: L.Polyline = createHitLine(line.coordinates, polyline);
      hitLine.bindTooltip(line.name, { sticky: true });
      hitLine.on("click", () => onSelectReference.current({ kind: "line", identifier: line.identifier }));
      wazeGroup.addLayer(polyline);
      wazeGroup.addLayer(hitLine);
    });
    props.wazeSnapshot.alerts.forEach((alert: WazeAlertFeature) => {
      const marker: L.Marker = alert.priorityKind
        ? createPinMarker(alert.coordinates, alert.iconName, alert.color, "priority", ringStateByIdentifier.get(alert.identifier) ?? null, alert.reportCount)
        : createPinMarker(alert.coordinates, alert.iconName, alert.color, isWazeTrafficLightFault(alert) ? "signal" : "report", null, alert.reportCount);
      marker.bindTooltip(describeEvent(alert) + ((alert.reportCount ?? 1) > 1 ? ` · ${alert.reportCount} reportes` : ""), { direction: "top", offset: [0, -14] });
      marker.on("click", () => onSelectReference.current({ kind: "alert", identifier: alert.identifier }));
      wazeGroup.addLayer(marker);
      if (alert.priorityKind || isWazeTrafficLightFault(alert)) fanPins.push({ marker, color: alert.color });
      else reportMarkers.push(marker);
    });
    props.endedIncidents.forEach((incident: TrackedEvent) => {
      const ringState: PinRingState = incident.review?.status ?? ((incident.viewers ?? []).length > 0 ? "viewed" : null);
      const marker: L.Marker = createPinMarker(incident.coordinates, incident.iconName, incident.color, "priority", ringState, 1, true);
      marker.bindTooltip(tooltipMarkup(describeEvent(incident), `Se retiró · ${formatClockTime(incident.endedAt ?? incident.lastSeenAt)}`), { direction: "top", offset: [0, -14], className: "rich-tooltip" });
      marker.on("click", () => onSelectReference.current({ kind: "event", identifier: incident.identifier }));
      wazeGroup.addLayer(marker);
      fanPins.push({ marker, color: incident.color });
    });
    overlapFanReference.current?.registerPins("waze", fanPins);
    hoverSpreadReference.current?.registerPins("waze", reportMarkers);
  }, [props.wazeSnapshot, props.endedIncidents, props.showWaze, ringStateByIdentifier]);

  // "Reubicar": one draggable pin, dropped where the incident really is. Only its first position is read from
  // props (it follows the operator's drag by itself), so a drop does not rebuild it under the pointer.
  const relocationIdentifier: string | null = props.relocation?.identifier ?? null;
  const relocationStart: LatitudeLongitude | null = props.relocation?.coordinates ?? null;
  const relocationStartReference = useRef<LatitudeLongitude | null>(null);
  relocationStartReference.current = relocationStart;
  const onRelocationMoveReference = useRef(props.onRelocationMove);
  onRelocationMoveReference.current = props.onRelocationMove;
  useEffect(() => {
    const start: LatitudeLongitude | null = relocationStartReference.current;
    if (!map || !relocationIdentifier || !start) return;
    const marker: L.Marker = L.marker(start, {
      draggable: true,
      zIndexOffset: 5000,
      icon: L.divIcon({ className: "", iconSize: [34, 34], iconAnchor: [17, 34], html: `<div class="relocation-pin">${iconSvgMarkup("map-pin", 28, 2)}</div>` }),
    });
    marker.bindTooltip("Arrastrá al lugar exacto", { permanent: true, direction: "top", offset: [0, -34] });
    marker.on("dragend", () => {
      const point: L.LatLng = marker.getLatLng();
      onRelocationMoveReference.current([point.lat, point.lng]);
    });
    marker.addTo(map);
    return () => {
      marker.remove();
    };
  }, [map, relocationIdentifier]);

  // Opens the shared popup wherever the current selection is, and closes it when the selection clears.
  useEffect(() => {
    const popup: L.Popup | null = popupReference.current;
    if (!map || !popup) return;
    if (props.selection && props.selectionCoordinates) {
      if (!map.hasLayer(popup)) {
        // Opening: Leaflet may pan once so the whole popup is visible.
        popup.setLatLng(props.selectionCoordinates);
        popup.openOn(map);
      } else {
        // Already open (a poll refreshed the coordinates): move it without pulling the map back to it.
        updateWithoutPanning(popup, () => popup.setLatLng(props.selectionCoordinates!));
      }
    } else if (map.hasLayer(popup)) {
      map.closePopup(popup);
    }
  }, [map, props.selection, props.selectionCoordinates]);

  // Drawer style: a ring marks what the drawer describes. The map narrows when the drawer opens, so once
  // that transition ends the map pans if the point ended up outside the visible area.
  const highlightKey: string = props.highlightCoordinates?.join(",") ?? "";
  useEffect(() => {
    if (!map || !props.highlightCoordinates) return;
    const coordinates: LatitudeLongitude = props.highlightCoordinates;
    const ring: L.CircleMarker = L.circleMarker(coordinates, { radius: 22, color: "#38adc2", weight: 3, fill: false, interactive: false }).addTo(map);
    const timer: number = window.setTimeout(() => {
      if (!map.getBounds().pad(-0.08).contains(coordinates)) map.panTo(coordinates);
    }, 900);
    return () => {
      window.clearTimeout(timer);
      ring.remove();
    };
    // `highlightKey` stands for the coordinates: polls hand over a new array with the same point.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [map, highlightKey]);

  // React changed the popup content's size (a review arrived, a section opened): let Leaflet re-measure and
  // re-position the popup, without panning (after the first look the operator moves the map freely).
  // Leaflet's own `popup.update()` would also rebuild the content node, which sent the scroll back to the top
  // and flickered on every poll; only the layout and position are redone here, and the scroll is kept.
  // Watching the size, not every render, also skips the work when a poll re-renders identical content.
  useEffect(() => {
    let frame: number = 0;
    const relayout = (): void => {
      frame = 0;
      const popup: L.Popup | null = popupReference.current;
      if (!popup || !map || !map.hasLayer(popup)) return;
      const scroller: HTMLElement | null = popup.getElement()?.querySelector<HTMLElement>(".leaflet-popup-content") ?? null;
      const scrollTop: number = scroller?.scrollTop ?? 0;
      const internals = popup as unknown as { _updateLayout: () => void; _updatePosition: () => void };
      internals._updateLayout();
      internals._updatePosition();
      if (scroller) scroller.scrollTop = scrollTop;
    };
    const observer: ResizeObserver = new ResizeObserver(() => {
      if (!frame) frame = window.requestAnimationFrame(relayout);
    });
    observer.observe(popupContainer);
    return () => {
      observer.disconnect();
      if (frame) window.cancelAnimationFrame(frame);
    };
  }, [map, popupContainer]);

  // Fly to a place requested from the drawer, a toast or the camera search. The fly animation cancels
  // Leaflet's own popup auto-pan, so once it ends the map is nudged until the whole popup is visible.
  useEffect(() => {
    if (!map || !props.focusRequest) return;
    // Keeping the zoom is a plain pan: flyTo would still zoom out and back in on the way.
    if (props.focusRequest.bounds?.length) map.flyToBounds(L.latLngBounds(props.focusRequest.bounds), { padding: [60, 60], maxZoom: 17, duration: 0.8 });
    else if (props.focusRequest.shouldKeepZoom) map.panTo(props.focusRequest.coordinates, { animate: true, duration: 0.6 });
    else map.flyTo(props.focusRequest.coordinates, Math.max(map.getZoom(), 17), { duration: 0.8 });
    const keepPopupInView = (): void => {
      const popupElement: HTMLElement | undefined = popupReference.current?.getElement();
      if (!popupElement || !map.hasLayer(popupReference.current!)) return;
      const padding: number = 24;
      const popupBounds: DOMRect = popupElement.getBoundingClientRect();
      const mapBounds: DOMRect = map.getContainer().getBoundingClientRect();
      const shiftRight: number = Math.min(0, popupBounds.left - mapBounds.left - padding);
      const shiftLeft: number = Math.max(0, popupBounds.right - mapBounds.right + padding);
      const shiftDown: number = Math.min(0, popupBounds.top - mapBounds.top - padding);
      const shiftUp: number = Math.max(0, popupBounds.bottom - mapBounds.bottom + padding);
      const horizontalShift: number = shiftRight || shiftLeft;
      const verticalShift: number = shiftDown || shiftUp;
      if (horizontalShift || verticalShift) map.panBy([horizontalShift, verticalShift]);
    };
    map.once("moveend", keepPopupInView);
    return () => {
      map.off("moveend", keepPopupInView);
    };
  }, [map, props.focusRequest]);

  return (
    <>
      <div ref={containerReference} className="map-canvas" role="application" aria-label="Mapa de cámaras y eventos Waze" />
      {createPortal(props.popupContent, popupContainer)}
    </>
  );
}

// Runs a popup change with Leaflet's auto-pan switched off. Leaflet pans the map to keep a popup in view on
// every update, which pulled the map back to the selected event each time the shared state was polled.
function updateWithoutPanning(popup: L.Popup, change: () => void): void {
  const options: L.PopupOptions = popup.options;
  const autoPan: boolean | undefined = options.autoPan;
  options.autoPan = false;
  try {
    change();
  } finally {
    options.autoPan = autoPan;
  }
}
