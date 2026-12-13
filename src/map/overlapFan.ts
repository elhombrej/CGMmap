// Bubble effect for pins that land on top of each other (an accident, a traffic-light report and an Omnia
// controller at the same corner). MapView registers its important pins here, per source (registerPins), and
// this module groups the ones closer than OVERLAP_PIXELS on screen at the current zoom:
// - A group shows as one bubble at its middle: a dark circle with how many pins it holds, ringed by the
//   pins' colours.
// - Hovering (or clicking, on a touch screen) the bubble fans the pins out in a circle around it, with thin
//   legs back to the real spot. Each pin works as usual there (tooltip, click opens its popup).
// - Leaving the fan for a moment folds it back into the bubble.
// Groups are worked out again after every zoom and whenever a source's pins change; while a fan is open that
// waits until it folds, so a poll never pulls the pins away from under the mouse.
// Ordinary Waze reports are not registered: they are small, sit underneath, and are many.

import L from "leaflet";

// Pins whose centres are closer than this (screen pixels) form one bubble.
const OVERLAP_PIXELS: number = 24;
// How long the mouse may be off the fan before it folds back.
const FOLD_DELAY_MILLISECONDS: number = 450;
// Space between fanned pins along the circle (pixels).
const FAN_SPACING_PIXELS: number = 44;
const FAN_MINIMUM_RADIUS_PIXELS: number = 38;
// Above every pin family (mapLayers.ts PIN_Z_INDEX) but the search pin's popup.
const BUBBLE_Z_INDEX: number = 6000;
const FANNED_PIN_Z_INDEX: number = 7000;

export interface FanPin {
  marker: L.Marker;
  // The pin's colour, shown as a slice of the bubble's ring.
  color: string;
}

interface RegisteredPin extends FanPin {
  // The true position (a fanned pin is moved temporarily).
  home: L.LatLng;
  zIndexOffset: number;
}

interface PinGroup {
  pins: RegisteredPin[];
  center: L.LatLng;
  bubble: L.Marker;
}

export class OverlapFan {
  private readonly map: L.Map;
  private readonly pinsBySource: Map<string, RegisteredPin[]> = new Map();
  private readonly bubbleLayer: L.LayerGroup = L.layerGroup();
  private readonly legLayer: L.LayerGroup = L.layerGroup();
  private groups: PinGroup[] = [];
  private openGroup: PinGroup | null = null;
  private foldTimer: number | null = null;
  private frame: number | null = null;
  private isRegroupWaiting: boolean = false;

  constructor(map: L.Map) {
    this.map = map;
    this.legLayer.addTo(map);
    this.bubbleLayer.addTo(map);
    map.on("zoomstart", () => this.fold(true));
    map.on("zoomend", () => this.scheduleRegroup());
  }

  // Replaces the pins of one source ("waze", "controllers"…). Call after the markers were added to the map.
  registerPins(source: string, pins: FanPin[]): void {
    // A source redrawn while its pins were fanned: the old markers are gone, so the fan closes first.
    if (this.openGroup && this.openGroup.pins.some((pin: RegisteredPin) => (this.pinsBySource.get(source) ?? []).includes(pin))) this.fold(true);
    this.pinsBySource.set(
      source,
      pins.map((pin: FanPin) => ({ ...pin, home: pin.marker.getLatLng(), zIndexOffset: pin.marker.options.zIndexOffset ?? 0 })),
    );
    this.scheduleRegroup();
  }

  // Regroups once per frame at most, and not while a fan is open (it runs when the fan folds).
  private scheduleRegroup(): void {
    if (this.openGroup) {
      this.isRegroupWaiting = true;
      return;
    }
    if (this.frame !== null) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      this.regroup();
    });
  }

  private regroup(): void {
    this.groups.forEach((group: PinGroup) => group.pins.forEach((pin: RegisteredPin) => setPinHidden(pin, false)));
    this.bubbleLayer.clearLayers();
    this.groups = [];
    const pins: RegisteredPin[] = [...this.pinsBySource.values()].flat().filter((pin: RegisteredPin) => this.map.hasLayer(pin.marker));
    // Greedy grouping: each pin joins the first group whose first pin is close enough on screen.
    const clusters: Array<{ point: L.Point; pins: RegisteredPin[] }> = [];
    pins.forEach((pin: RegisteredPin) => {
      const point: L.Point = this.map.latLngToLayerPoint(pin.home);
      const cluster = clusters.find((candidate) => candidate.point.distanceTo(point) < OVERLAP_PIXELS);
      if (cluster) cluster.pins.push(pin);
      else clusters.push({ point, pins: [pin] });
    });
    clusters
      .filter((cluster) => cluster.pins.length > 1)
      .forEach((cluster) => {
        const latitude: number = cluster.pins.reduce((sum: number, pin: RegisteredPin) => sum + pin.home.lat, 0) / cluster.pins.length;
        const longitude: number = cluster.pins.reduce((sum: number, pin: RegisteredPin) => sum + pin.home.lng, 0) / cluster.pins.length;
        const center: L.LatLng = L.latLng(latitude, longitude);
        const bubble: L.Marker = createBubble(center, cluster.pins);
        const group: PinGroup = { pins: cluster.pins, center, bubble };
        bubble.on("mouseover", () => this.unfold(group));
        bubble.on("click", () => this.unfold(group));
        cluster.pins.forEach((pin: RegisteredPin) => setPinHidden(pin, true));
        this.bubbleLayer.addLayer(bubble);
        this.groups.push(group);
      });
  }

  // Fans a group's pins out in a circle around the bubble.
  private unfold(group: PinGroup): void {
    this.cancelFold();
    if (this.openGroup === group) return;
    this.fold(true);
    this.openGroup = group;
    const center: L.Point = this.map.latLngToLayerPoint(group.center);
    const count: number = group.pins.length;
    const radius: number = Math.max(FAN_MINIMUM_RADIUS_PIXELS, (FAN_SPACING_PIXELS * count) / (2 * Math.PI));
    group.bubble.getElement()?.querySelector(".pin-bubble")?.classList.add("is-open");
    group.pins.forEach((pin: RegisteredPin, index: number) => {
      // Starts at the top and goes clockwise.
      const angle: number = -Math.PI / 2 + (2 * Math.PI * index) / count;
      const fanned: L.LatLng = this.map.layerPointToLatLng(center.add(L.point(Math.cos(angle) * radius, Math.sin(angle) * radius)));
      pin.marker.setLatLng(fanned);
      pin.marker.setZIndexOffset(FANNED_PIN_Z_INDEX);
      setPinHidden(pin, false);
      this.legLayer.addLayer(L.polyline([group.center, fanned], { color: "#121212", weight: 1.5, opacity: 0.55, interactive: false }));
      pin.marker.on("mouseover", this.cancelFold);
      pin.marker.on("mouseout", this.scheduleFold);
    });
    group.bubble.on("mouseout", this.scheduleFold);
  }

  private readonly cancelFold = (): void => {
    if (this.foldTimer !== null) window.clearTimeout(this.foldTimer);
    this.foldTimer = null;
  };

  private readonly scheduleFold = (): void => {
    this.cancelFold();
    this.foldTimer = window.setTimeout(() => this.fold(false), FOLD_DELAY_MILLISECONDS);
  };

  // Puts the open fan's pins back home behind the bubble. `isQuiet` skips the waiting regroup (the caller
  // regroups or is about to).
  private fold(isQuiet: boolean): void {
    this.cancelFold();
    const group: PinGroup | null = this.openGroup;
    if (!group) return;
    this.openGroup = null;
    this.legLayer.clearLayers();
    group.bubble.getElement()?.querySelector(".pin-bubble")?.classList.remove("is-open");
    group.bubble.off("mouseout", this.scheduleFold);
    group.pins.forEach((pin: RegisteredPin) => {
      pin.marker.off("mouseover", this.cancelFold);
      pin.marker.off("mouseout", this.scheduleFold);
      pin.marker.setLatLng(pin.home);
      pin.marker.setZIndexOffset(pin.zIndexOffset);
      setPinHidden(pin, true);
    });
    if (this.isRegroupWaiting || isQuiet) {
      this.isRegroupWaiting = false;
      this.scheduleRegroup();
    }
  }
}

// Hides a pin behind its bubble (its tooltip too) or shows it again.
function setPinHidden(pin: RegisteredPin, isHidden: boolean): void {
  const element: HTMLElement | undefined = pin.marker.getElement();
  if (element) element.classList.toggle("is-in-bubble", isHidden);
  if (isHidden) pin.marker.closeTooltip();
}

// The bubble: a dark circle with the number of pins, ringed by their colours (one slice each).
function createBubble(center: L.LatLng, pins: RegisteredPin[]): L.Marker {
  const size: number = 34;
  const slice: number = 360 / pins.length;
  const ring: string = pins.map((pin: RegisteredPin, index: number) => `${pin.color} ${index * slice}deg ${(index + 1) * slice}deg`).join(", ");
  return L.marker(center, {
    zIndexOffset: BUBBLE_Z_INDEX,
    keyboard: true,
    title: `${pins.length} avisos en este lugar`,
    icon: L.divIcon({
      className: "",
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      html: `<div class="pin-bubble" style="--bubble-ring:conic-gradient(${ring})"><span>${pins.length}</span></div>`,
    }),
  });
}
