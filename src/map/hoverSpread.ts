// Spreads the small pins that are too close together to pick one: the cameras and the ordinary Waze reports.
// MapView registers them here, per source. Resting the mouse on a crowded pin moves its neighbours apart, below it and to
// its sides (the hover card opens above), each with a thin leg to its real spot. There they work as usual. Leaving them
// for a moment puts them back.
//
// This happens only at the maximum zoom. Before that, zooming in is what separates the pins.
//
// The important pins have bubbles instead (src/map/overlapFan.ts). A pin belongs to only one of the two, because both
// move their pins.

import L from "leaflet";

// Neighbours whose centres are closer than this to the pin (screen pixels) are moved apart.
const CROWDED_PIXELS: number = 28;
// More than these would open too wide. The nearest ones are taken.
const MAXIMUM_NEIGHBOURS: number = 8;
// The mouse has to rest this long, so crossing the map does not open every group on the way.
const REST_MILLISECONDS: number = 130;
const FOLD_DELAY_MILLISECONDS: number = 450;
const SPACING_PIXELS: number = 38;
const MINIMUM_RADIUS_PIXELS: number = 42;
// Above the bubbles, so nothing covers the pins while they are apart.
const SPREAD_PIN_Z_INDEX: number = 7000;

interface SpreadPin {
  marker: L.Marker;
  home: L.LatLng;
  zIndexOffset: number;
}

export class HoverSpread {
  private readonly map: L.Map;
  private readonly pinsBySource: Map<string, SpreadPin[]> = new Map();
  private readonly legLayer: L.LayerGroup = L.layerGroup();
  private openPins: SpreadPin[] = [];
  private restTimer: number | undefined;
  private foldTimer: number | undefined;
  private hoveredPin: SpreadPin | null = null;
  private lastMouseEvent: MouseEvent | null = null;

  constructor(map: L.Map) {
    this.map = map;
    this.legLayer.addTo(map);
    map.getContainer().addEventListener("mousemove", (mouseEvent: MouseEvent) => {
      this.lastMouseEvent = mouseEvent;
    });
    map.on("zoomstart", () => this.fold());
    // Zooming in with the wheel can leave the mouse resting on the same pin, which sends no new "mouseover".
    map.on("zoomend", () => {
      if (this.hoveredPin) this.spreadAfterRest();
    });
    map.on("unload", () => {
      window.clearTimeout(this.restTimer);
      window.clearTimeout(this.foldTimer);
    });
  }

  // Replaces the pins of one source ("cameras", "waze"). Call after the markers were added to the map.
  registerPins(source: string, markers: L.Marker[]): void {
    const previous: SpreadPin[] = this.pinsBySource.get(source) ?? [];
    if (this.openPins.some((pin: SpreadPin) => previous.includes(pin))) this.fold();
    if (this.hoveredPin && previous.includes(this.hoveredPin)) this.hoveredPin = null;
    const pins: SpreadPin[] = markers.map((marker: L.Marker) => ({ marker, home: marker.getLatLng(), zIndexOffset: marker.options.zIndexOffset ?? 0 }));
    pins.forEach((pin: SpreadPin) => {
      pin.marker.on("mouseover", () => this.enter(pin));
      pin.marker.on("mouseout", () => this.leave(pin));
    });
    this.pinsBySource.set(source, pins);
  }

  private enter(pin: SpreadPin): void {
    this.hoveredPin = pin;
    if (this.openPins.includes(pin)) window.clearTimeout(this.foldTimer);
    // With others open, this one waits until they fold.
    else if (!this.openPins.length) this.spreadAfterRest();
  }

  private leave(pin: SpreadPin): void {
    if (this.hoveredPin === pin) this.hoveredPin = null;
    window.clearTimeout(this.restTimer);
    if (!this.openPins.includes(pin)) return;
    window.clearTimeout(this.foldTimer);
    this.foldTimer = window.setTimeout(() => {
      this.fold();
      if (this.hoveredPin) this.spreadAfterRest();
    }, FOLD_DELAY_MILLISECONDS);
  }

  private spreadAfterRest(): void {
    window.clearTimeout(this.restTimer);
    if (this.map.getZoom() < this.map.getMaxZoom()) return;
    this.restTimer = window.setTimeout(() => {
      if (this.hoveredPin) this.spread(this.hoveredPin);
    }, REST_MILLISECONDS);
  }

  private spread(hoveredPin: SpreadPin): void {
    const pins: SpreadPin[] = [...this.pinsBySource.values()].flat().filter((pin: SpreadPin) => this.map.hasLayer(pin.marker));
    const pointOf = (pin: SpreadPin): L.Point => this.map.latLngToLayerPoint(pin.home);
    // The pins of a group overlap, so the one on top is not always the one the mouse is pointing at. That one stays.
    const mousePoint: L.Point = this.lastMouseEvent ? this.map.mouseEventToLayerPoint(this.lastMouseEvent) : pointOf(hoveredPin);
    const [center] = nearestPins(pins, pointOf, mousePoint, Infinity);
    if (!center) return;
    const centerPoint: L.Point = pointOf(center);
    const neighbours: SpreadPin[] = nearestPins(pins.filter((pin: SpreadPin) => pin !== center), pointOf, centerPoint, CROWDED_PIXELS).slice(0, MAXIMUM_NEIGHBOURS);
    if (!neighbours.length) return;
    this.openPins = [center, ...neighbours];
    center.marker.setZIndexOffset(SPREAD_PIN_Z_INDEX);
    const radius: number = Math.max(MINIMUM_RADIUS_PIXELS, (SPACING_PIXELS * (neighbours.length - 1)) / Math.PI);
    // From right to left through the bottom, in the order they already have, so the legs do not cross.
    const angleOf = (pin: SpreadPin): number => {
      const offset: L.Point = pointOf(pin).subtract(centerPoint);
      return offset.y >= 0 ? Math.atan2(offset.y, offset.x) : offset.x >= 0 ? 0 : Math.PI;
    };
    [...neighbours].sort((first: SpreadPin, second: SpreadPin) => angleOf(first) - angleOf(second)).forEach((pin: SpreadPin, index: number) => {
      const angle: number = neighbours.length === 1 ? angleOf(pin) : (Math.PI * index) / (neighbours.length - 1);
      const place: L.LatLng = this.map.layerPointToLatLng(centerPoint.add(L.point(Math.cos(angle) * radius, Math.sin(angle) * radius)));
      pin.marker.setLatLng(place);
      pin.marker.setZIndexOffset(SPREAD_PIN_Z_INDEX);
      this.legLayer.addLayer(L.polyline([pin.home, place], { color: "#121212", weight: 1.5, opacity: 0.55, interactive: false }));
    });
    this.openPins.forEach((pin: SpreadPin) => pin.marker.getElement()?.classList.add("is-spread"));
  }

  private fold(): void {
    window.clearTimeout(this.restTimer);
    window.clearTimeout(this.foldTimer);
    this.legLayer.clearLayers();
    this.openPins.forEach((pin: SpreadPin) => {
      pin.marker.setLatLng(pin.home);
      pin.marker.setZIndexOffset(pin.zIndexOffset);
      pin.marker.getElement()?.classList.remove("is-spread");
    });
    this.openPins = [];
  }
}

// The pins within `radius` pixels of a point, the nearest first.
function nearestPins(pins: SpreadPin[], pointOf: (pin: SpreadPin) => L.Point, point: L.Point, radius: number): SpreadPin[] {
  return pins
    .map((pin: SpreadPin) => ({ pin, distance: pointOf(pin).distanceTo(point) }))
    .filter(({ distance }) => distance <= radius)
    .sort((first, second) => first.distance - second.distance)
    .map(({ pin }) => pin);
}
