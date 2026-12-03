// The Leaflet map. It owns the Leaflet instance imperatively (Leaflet is not React) and redraws
// two layer groups from props: cameras from My Maps and the Waze feed. Priority events take their
// ring state from the shared tracked events, so when anyone marks an event "Visto" or "No ubicable"
// the server broadcast reaches every browser and this component restyles the pin.
//
// src/App.tsx renders this component, passes the data from useSharedState and loadCameras, and
// supplies `popupContent`; MapView renders that React content into a single Leaflet popup through a
// portal, so the popup buttons stay live React components. `onMapReady` hands the map to the bus layer.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { createPortal } from "react-dom";
import L from "leaflet";
import "leaflet/dist/leaflet.css";

import type { LatitudeLongitude, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeLineFeature, WazeSnapshot } from "../../shared/types";
import type { CameraFeature } from "./parseKml";
import { BASE_MAPS, CAMERA_COLOR, DEFAULT_BASE_MAP, createPinMarker, type BaseMap } from "./mapLayers";
import { describeEvent } from "../format";

// What the user clicked. `event` is a tracked event opened from the drawer history (it may no longer be in the feed).
export type MapSelection =
  | { kind: "alert"; identifier: string }
  | { kind: "event"; identifier: string }
  | { kind: "line"; identifier: string }
  | { kind: "camera"; identifier: string };

// A request from outside the map (drawer row, toast) to fly to a place. `requestNumber` makes repeated requests distinct.
export interface FocusRequest {
  coordinates: LatitudeLongitude;
  requestNumber: number;
}

interface MapViewProps {
  wazeSnapshot: WazeSnapshot | null;
  trackedEvents: TrackedEvent[];
  cameras: CameraFeature[];
  cameraSearchText: string;
  showCameras: boolean;
  showWaze: boolean;
  baseMapName: string;
  initialView: [number, number, number] | null;
  selection: MapSelection | null;
  selectionCoordinates: LatitudeLongitude | null;
  popupContent: ReactNode;
  focusRequest: FocusRequest | null;
  onSelect: (selection: MapSelection | null) => void;
  onViewChange: (view: [number, number, number]) => void;
  onMapReady: (map: L.Map | null) => void;
}

const MONTEVIDEO_CENTER: [number, number, number] = [-34.88, -56.16, 12];

export function MapView(props: MapViewProps): ReactElement {
  const containerReference = useRef<HTMLDivElement | null>(null);
  const [map, setMap] = useState<L.Map | null>(null);
  const cameraGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const wazeGroupReference = useRef<L.LayerGroup>(L.layerGroup());
  const popupContainer: HTMLDivElement = useMemo(() => document.createElement("div"), []);
  const popupReference = useRef<L.Popup | null>(null);
  // Callbacks change on every App render; refs let the Leaflet handlers always call the latest one.
  const onSelectReference = useRef(props.onSelect);
  onSelectReference.current = props.onSelect;
  const onViewChangeReference = useRef(props.onViewChange);
  onViewChangeReference.current = props.onViewChange;

  // Creates the Leaflet map once and tears it down on unmount.
  useEffect(() => {
    if (!containerReference.current) return;
    const [latitude, longitude, zoom] = props.initialView ?? MONTEVIDEO_CENTER;
    const leafletMap: L.Map = L.map(containerReference.current, { zoomControl: false }).setView([latitude, longitude], zoom);
    L.control.zoom({ position: "bottomright" }).addTo(leafletMap);
    cameraGroupReference.current.addTo(leafletMap);
    wazeGroupReference.current.addTo(leafletMap);
    leafletMap.on("moveend", () => {
      const center: L.LatLng = leafletMap.getCenter();
      onViewChangeReference.current([center.lat, center.lng, leafletMap.getZoom()]);
    });
    popupReference.current = L.popup({ maxWidth: 340, minWidth: 260, autoPanPadding: [40, 40] }).setContent(popupContainer);
    leafletMap.on("popupclose", (popupEvent: L.PopupEvent) => {
      if (popupEvent.popup === popupReference.current) onSelectReference.current(null);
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
    const resizeObserver: ResizeObserver = new ResizeObserver(() => map.invalidateSize());
    resizeObserver.observe(containerReference.current);
    return () => resizeObserver.disconnect();
  }, [map]);

  // Cameras: redrawn when the list, the search text or the switch change.
  useEffect(() => {
    const cameraGroup: L.LayerGroup = cameraGroupReference.current;
    cameraGroup.clearLayers();
    if (!props.showCameras) return;
    const query: string = props.cameraSearchText.trim().toLowerCase();
    props.cameras
      .filter((camera: CameraFeature) => !query || `${camera.name} ${camera.extraFields.map(([, value]) => value).join(" ")}`.toLowerCase().includes(query))
      .forEach((camera: CameraFeature) => {
        const marker: L.Marker = createPinMarker(camera.coordinates, "cctv", CAMERA_COLOR, "camera");
        marker.bindTooltip(camera.name, { direction: "top", offset: [0, -8] });
        marker.on("click", () => onSelectReference.current({ kind: "camera", identifier: camera.identifier }));
        cameraGroup.addLayer(marker);
      });
  }, [props.cameras, props.cameraSearchText, props.showCameras]);

  // Review status per event, so priority pins can show their ring.
  const reviewStatusByIdentifier: Map<string, ReviewStatus | null> = useMemo(
    () => new Map(props.trackedEvents.map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent.review?.status ?? null])),
    [props.trackedEvents],
  );

  // Waze: lines underneath, regular reports above, accidents and stopped vehicles on top.
  useEffect(() => {
    const wazeGroup: L.LayerGroup = wazeGroupReference.current;
    wazeGroup.clearLayers();
    if (!props.showWaze || !props.wazeSnapshot) return;
    props.wazeSnapshot.lines.forEach((line: WazeLineFeature) => {
      // Irregularities are dashed so they never read as a jam level colour.
      const polyline: L.Polyline = L.polyline(line.coordinates, {
        color: line.color,
        weight: 4,
        opacity: 0.8,
        lineCap: "round",
        dashArray: line.layer === "irregularities" ? "6 8" : undefined,
      });
      polyline.bindTooltip(line.name, { sticky: true });
      polyline.on("click", () => onSelectReference.current({ kind: "line", identifier: line.identifier }));
      wazeGroup.addLayer(polyline);
    });
    props.wazeSnapshot.alerts.forEach((alert: WazeAlertFeature) => {
      const marker: L.Marker = alert.priorityKind
        ? createPinMarker(alert.coordinates, alert.iconName, alert.color, "priority", reviewStatusByIdentifier.get(alert.identifier) ?? null)
        : createPinMarker(alert.coordinates, alert.iconName, alert.color, "report");
      marker.bindTooltip(describeEvent(alert), { direction: "top", offset: [0, -14] });
      marker.on("click", () => onSelectReference.current({ kind: "alert", identifier: alert.identifier }));
      wazeGroup.addLayer(marker);
    });
  }, [props.wazeSnapshot, props.showWaze, reviewStatusByIdentifier]);

  // Opens the shared popup wherever the current selection is, and closes it when the selection clears.
  useEffect(() => {
    const popup: L.Popup | null = popupReference.current;
    if (!map || !popup) return;
    if (props.selection && props.selectionCoordinates) {
      popup.setLatLng(props.selectionCoordinates);
      if (!map.hasLayer(popup)) popup.openOn(map);
    } else if (map.hasLayer(popup)) {
      map.closePopup(popup);
    }
  }, [map, props.selection, props.selectionCoordinates]);

  // React rendered new popup content (for example a review arrived): let Leaflet re-measure and re-position it.
  useLayoutEffect(() => {
    popupReference.current?.update();
  }, [props.popupContent]);

  // Fly to a place requested from the drawer or a toast. The fly animation cancels Leaflet's own
  // popup auto-pan, so once it ends the map is nudged until the whole popup is visible.
  useEffect(() => {
    if (!map || !props.focusRequest) return;
    map.flyTo(props.focusRequest.coordinates, Math.max(map.getZoom(), 17), { duration: 0.8 });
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

// Fits the map to every visible camera and Waze point. Used by the sidebar "Ajustar" button.
export function fitMapToContent(map: L.Map, coordinates: LatitudeLongitude[]): void {
  if (coordinates.length) map.fitBounds(L.latLngBounds(coordinates), { padding: [40, 40], maxZoom: 16 });
}
