// Live Montevideo buses on the map. This is plain Leaflet code (no React) because markers persist
// between refreshes and glide to their new position, which is easier to manage imperatively.
// src/buses/useBusSession.ts creates one BusLayer once the map exists, feeds it parsed positions
// every 10 seconds during a 40-second session, and clears it when the session ends.
//
// The feed has no heading, so BusHeadingTracker works it out from how each bus moved between two readings.
// useBusSession owns one tracker and also feeds it from a quiet background fetch once a minute, so the
// direction is already known when the operator switches buses on or opens an event.

import L from "leaflet";
import { iconSvgMarkup } from "../icons";
import { distanceMeters } from "../map/geometry";

export interface BusPosition {
  identifier: string;
  busNumber: string | number;
  // The fleet number painted on the bus ("598").
  fleetNumber: string;
  company: string;
  coordinates: [number, number];
  line: string;
  // The city's code of the route variant the bus is running, or "" when the feed does not say.
  variantCode: string;
  origin: string;
  destination: string;
  subline: string;
  speed: number | null;
  reportedAt: number;
  heading: number | null;
  // How long the marker takes to reach `coordinates`, when they are where the bus will be after that time
  // (src/busCameras/positionEstimate.ts). Without it the marker goes to the last report.
  glideMilliseconds?: number;
}

export interface ParsedBusFeed {
  buses: BusPosition[];
  rawCount: number;
  invalidPositionCount: number;
  sampleKeys: string[];
}

const MINIMUM_MOVE_METERS: number = 15; // ignore GPS jitter when computing direction
const COMPASS_NAMES: string[] = ["N", "NE", "E", "SE", "S", "SO", "O", "NO"];

type LooseRecord = Record<string, unknown>;

// The bus API has changed field names over time, so position and company are read from several candidates.
function pickCoordinates(record: LooseRecord): [number, number] {
  const location = (record.location || record.position || record.geometry || {}) as LooseRecord;
  if (Array.isArray(location.coordinates)) return [Number(location.coordinates[1]), Number(location.coordinates[0])]; // GeoJSON is [lon, lat]
  const latitude = location.lat ?? location.latitude ?? location.y ?? record.lat ?? record.latitude;
  const longitude = location.lng ?? location.lon ?? location.longitude ?? location.x ?? record.lng ?? record.lon ?? record.longitude;
  return [Number(latitude), Number(longitude)];
}

// "2026-11-21T20:15:06.000-03" has an offset without minutes, which browsers reject: make it "-03:00".
function parseBusTime(text: unknown): number {
  const milliseconds: number = Date.parse(String(text || "").replace(/([+-]\d\d)$/, "$1:00"));
  return Number.isFinite(milliseconds) ? milliseconds : 0;
}

function isValidPosition([latitude, longitude]: [number, number]): boolean {
  return Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && !(latitude === 0 && longitude === 0);
}

// Parses the raw feed, keeping the newest record per bus and dropping GPS glitches such as [0, 0].
export function parseBusFeed(data: unknown): ParsedBusFeed {
  const container = data as LooseRecord;
  const list: LooseRecord[] = (Array.isArray(data) ? data : (container.buses || container.data || container.items || container.results || container.features || [])) as LooseRecord[];
  const newestByIdentifier: Map<string, BusPosition> = new Map();
  let invalidPositionCount: number = 0;
  list.forEach((record: LooseRecord, recordIndex: number) => {
    const source: LooseRecord = record.properties ? { ...(record.properties as LooseRecord), location: record.geometry } : record;
    const coordinates: [number, number] = pickCoordinates(source);
    if (!isValidPosition(coordinates)) {
      invalidPositionCount++;
      return;
    }
    const rawCompany = source.company ?? source.companyName ?? source.empresa ?? source.operador ?? source.operator ?? source.agency ?? "";
    const company: string = String(
      typeof rawCompany === "object" && rawCompany ? ((rawCompany as LooseRecord).name ?? (rawCompany as LooseRecord).nombre ?? "") : rawCompany,
    );
    const busNumber = (source.busId ?? source.id ?? source.vehicleId ?? source.identifier ?? recordIndex) as string | number;
    const speedValue = source.speed ?? source.velocidad;
    // The feed now sends busId as "bus:<company id>:<fleet number>"; the fleet number is the last part.
    const fleetNumber: number = Number(String(busNumber).split(":").pop());
    const bus: BusPosition = {
      identifier: `${company.toUpperCase()}-${busNumber}`, // busId alone repeats across companies
      busNumber,
      fleetNumber: Number.isFinite(fleetNumber) ? String(fleetNumber) : String(busNumber),
      company,
      coordinates,
      line: String(source.line ?? source.lineName ?? source.lineVariantDescription ?? source.linea ?? ""),
      variantCode: String(source.lineVariantId ?? source.lineVariant ?? ""),
      origin: String(source.origin ?? ""),
      destination: String(source.destination ?? source.destino ?? ""),
      subline: String(source.subline ?? ""),
      speed: speedValue === undefined || speedValue === null ? null : Number(speedValue),
      reportedAt: parseBusTime(source.timestamp ?? source.time ?? source.lastUpdate),
      heading: null,
    };
    const previous: BusPosition | undefined = newestByIdentifier.get(bus.identifier);
    if (!previous || bus.reportedAt >= previous.reportedAt) newestByIdentifier.set(bus.identifier, bus);
  });
  return { buses: [...newestByIdentifier.values()], rawCount: list.length, invalidPositionCount, sampleKeys: list[0] ? Object.keys(list[0]) : [] };
}

// Compass bearing from one point to another: 0 = north, clockwise.
export function bearingDegrees([latitude1, longitude1]: [number, number], [latitude2, longitude2]: [number, number]): number {
  const radians: number = Math.PI / 180;
  const deltaLongitude: number = (longitude2 - longitude1) * radians;
  const y: number = Math.sin(deltaLongitude) * Math.cos(latitude2 * radians);
  const x: number = Math.cos(latitude1 * radians) * Math.sin(latitude2 * radians) - Math.sin(latitude1 * radians) * Math.cos(latitude2 * radians) * Math.cos(deltaLongitude);
  return (Math.atan2(y, x) / radians + 360) % 360;
}

// Remembers where each bus was and fills `heading` from its movement. A bus must move at least
// MINIMUM_MOVE_METERS to get (or change) a heading, so GPS jitter at a stop does not spin the arrow.
// A reading older than five minutes is forgotten, because by then the bus may be on another trip.
export class BusHeadingTracker {
  private readonly lastSeen: Map<string, { anchor: [number, number]; heading: number | null; seenAt: number }> = new Map();

  // Keeps a heading the bus itself reported, for when it stops and no longer reports one.
  remember(identifier: string, heading: number): void {
    const seen = this.lastSeen.get(identifier);
    if (seen) seen.heading = heading;
  }

  // What the tracker knows as text, and back, so src/busCameras/useBusCameras.ts can keep it through a page reload.
  toText(): string {
    return JSON.stringify([...this.lastSeen]);
  }

  restore(text: string): void {
    (JSON.parse(text) as Array<[string, { anchor: [number, number]; heading: number | null; seenAt: number }]>).forEach(([identifier, seen]) => this.lastSeen.set(identifier, seen));
  }

  // Sets `heading` on every bus of one refresh (mutates the objects, which are fresh from parseBusFeed).
  apply(buses: BusPosition[], now: number = Date.now()): void {
    buses.forEach((bus: BusPosition) => {
      const previous = this.lastSeen.get(bus.identifier);
      let anchor: [number, number] = bus.coordinates;
      let heading: number | null = null;
      if (previous && now - previous.seenAt < 5 * 60000) {
        anchor = previous.anchor;
        heading = previous.heading;
        if (distanceMeters(previous.anchor, bus.coordinates) >= MINIMUM_MOVE_METERS) {
          heading = bearingDegrees(previous.anchor, bus.coordinates);
          anchor = bus.coordinates;
        }
      }
      this.lastSeen.set(bus.identifier, { anchor, heading, seenAt: now });
      bus.heading = heading;
    });
    if (this.lastSeen.size > 3000) {
      const cutoff: number = now - 10 * 60000;
      this.lastSeen.forEach((value, key: string) => {
        if (value.seenAt < cutoff) this.lastSeen.delete(key);
      });
    }
  }
}

// "PLAYA DEL CERRO" -> "Playa Del Cerro" -> small words lowered: "Playa del Cerro".
export function toTitleCase(text: string): string {
  return text
    .toLowerCase()
    .replace(/(^|[\s(/-])(\p{L})/gu, (_match: string, before: string, letter: string) => before + letter.toUpperCase())
    .replace(/\s(De|Del|La|Las|Los|Y|E)\b/g, (word: string) => word.toLowerCase());
}

function escapeHtml(text: unknown): string {
  return String(text ?? "").replace(/[&<>"']/g, (character: string) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[character] as string);
}

// One marker on the map and what it last showed.
interface BusEntry {
  marker: L.Marker;
  bus: BusPosition;
  angle: number;
  isHeadingKnown: boolean;
  // The movement in progress; null while the marker is where the bus last reported.
  glide: { start: L.LatLng; target: [number, number]; startedAt: number; duration: number } | null;
  // When the bus last changed position, to know how long to take for the next change.
  movedAt: number;
}

// A marker takes as long to reach a new position as the bus took to report it, within these limits. Longer would look
// smoother, but the position is already old when it arrives.
const SHORTEST_GLIDE_MILLISECONDS: number = 2000;
const LONGEST_GLIDE_MILLISECONDS: number = 8000;
// Ten small steps a second look continuous at a bus's speed and cost little with a hundred buses in view.
const GLIDE_STEP_MILLISECONDS: number = 100;

// How a layer differs from the city's buses: src/busCameras/useBusCameras.ts gives its own colour and opens the camera
// on click instead of the popup.
export interface BusLayerOptions {
  markerClassName?: string;
  onBusClick?: (bus: BusPosition) => void;
  // Buses painted in the highlight colour.
  isHighlighted?: (bus: BusPosition) => boolean;
  // The bus the operator chose: ringed, larger and above the others.
  isChosen?: (bus: BusPosition) => boolean;
}

export class BusLayer {
  private readonly group: L.LayerGroup;
  private readonly entries: Map<string, BusEntry> = new Map();
  private showAllBuses: boolean = false;
  private glideTimer: number | undefined;
  private isMapZooming: boolean = false;

  constructor(private readonly map: L.Map, private readonly options: BusLayerOptions = {}) {
    this.group = L.layerGroup().addTo(map);
    // Buses that enter the view after moving the map get their marker then.
    map.on("moveend", () => this.applyVisibility());
    // Moving a marker during the zoom animation would misplace it.
    map.on("zoomstart", () => { this.isMapZooming = true; });
    map.on("zoomend", () => { this.isMapZooming = false; });
  }

  setVisibility(showAllBuses: boolean): void {
    this.showAllBuses = showAllBuses;
    this.applyVisibility();
  }

  // How many buses the layer holds, for the sidebar switch.
  count(): number {
    return this.entries.size;
  }

  // Removes every marker so the next session never starts with stale positions.
  clear(): void {
    this.group.clearLayers();
    this.entries.clear();
    this.stopGlideTimer();
  }

  // Applies one refresh: new buses get markers, known buses glide and turn, missing buses disappear.
  // The headings were already filled by useBusSession's BusHeadingTracker.
  update(buses: BusPosition[]): void {
    const seenIdentifiers: Set<string> = new Set();
    buses.forEach((bus: BusPosition) => {
      seenIdentifiers.add(bus.identifier);
      const entry: BusEntry | undefined = this.entries.get(bus.identifier);
      if (!entry) {
        const isHeadingKnown: boolean = bus.heading !== null;
        const angle: number = bus.heading ?? 0;
        const marker: L.Marker = L.marker(bus.coordinates, { icon: this.createIcon(angle, isHeadingKnown), zIndexOffset: 200, riseOnHover: true, riseOffset: 1500 });
        const newEntry: BusEntry = { marker, bus, angle, isHeadingKnown, glide: null, movedAt: Date.now() };
        const onBusClick = this.options.onBusClick;
        if (onBusClick) marker.on("click", () => onBusClick(newEntry.bus));
        else marker.bindPopup(this.createPopupHtml(bus), { maxWidth: 300 });
        this.entries.set(bus.identifier, newEntry);
      } else {
        entry.bus = bus;
        entry.marker.getPopup()?.setContent(this.createPopupHtml(bus));
        this.startGlide(entry, bus.coordinates);
        this.applyHeading(entry);
      }
    });
    this.entries.forEach((entry: BusEntry, identifier: string) => {
      if (!seenIdentifiers.has(identifier)) {
        this.group.removeLayer(entry.marker);
        this.entries.delete(identifier);
      }
    });
    this.applyVisibility();
  }

  // Only the buses in view (and a little around) have a marker on the page: hundreds of them outside it would make
  // moving the map slow. A bus with its popup open keeps its marker, because removing it closes the popup.
  private applyVisibility(): void {
    if (!this.entries.size) return;
    const drawnArea: L.LatLngBounds = this.map.getBounds().pad(0.2);
    this.entries.forEach((entry: BusEntry) => {
      const isVisible: boolean = this.showAllBuses && (drawnArea.contains(entry.bus.coordinates) || entry.marker.isPopupOpen());
      if (isVisible && !this.group.hasLayer(entry.marker)) this.group.addLayer(entry.marker);
      if (!isVisible && this.group.hasLayer(entry.marker)) this.group.removeLayer(entry.marker);
      if (!isVisible) return;
      const isChosen: boolean = this.options.isChosen?.(entry.bus) ?? false;
      const markerClasses: DOMTokenList | undefined = entry.marker.getElement()?.querySelector(".bus-marker")?.classList;
      markerClasses?.toggle("is-highlighted", this.options.isHighlighted?.(entry.bus) ?? false);
      markerClasses?.toggle("is-chosen", isChosen);
      if (this.options.isChosen) entry.marker.setZIndexOffset(isChosen ? 2000 : 200);
    });
  }

  private createIcon(angle: number, isHeadingKnown: boolean): L.DivIcon {
    const size: number = 20;
    return L.divIcon({
      // Takes the mouse well beyond the arrow and grows under it (theme.css): the arrow is small, and it moves.
      className: "is-bus-pin",
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      html:
        `<div class="bus-marker ${this.options.markerClassName ?? ""}">` +
        `<div class="bus-arrow ${isHeadingKnown ? "" : "is-unknown"}" style="transform:rotate(${angle}deg)">` +
        `<svg viewBox="0 0 24 24"><path class="head" d="M12 2 L21 21 L12 16.5 L3 21 Z"/><circle class="dot" cx="12" cy="12" r="6"/></svg></div>` +
        `</div>`,
    });
  }

  // Turns the arrow by the shortest way round (350 degrees to 10 degrees is a 20-degree turn, not 340).
  private applyHeading(entry: BusEntry): void {
    const heading: number | null = entry.bus.heading;
    if (heading === null) return;
    const wasKnown: boolean = entry.isHeadingKnown;
    entry.angle = wasKnown ? entry.angle + (((heading - entry.angle + 540) % 360) - 180) : heading;
    entry.isHeadingKnown = true;
    const arrow: HTMLElement | null | undefined = entry.marker.getElement()?.querySelector(".bus-arrow");
    if (!arrow) {
      entry.marker.setIcon(this.createIcon(entry.angle, true));
      return;
    }
    if (!wasKnown) {
      arrow.style.transition = "none";
      arrow.classList.remove("is-unknown");
      arrow.style.transform = `rotate(${entry.angle}deg)`;
      void arrow.offsetWidth; // force a layout so the next change animates again
      arrow.style.transition = "";
    } else {
      arrow.style.transform = `rotate(${entry.angle}deg)`;
    }
  }

  // Starts sliding a marker to its new position. Big jumps (more than about 1 km) and buses out of view move
  // instantly, and a bus that did not move is left alone.
  private startGlide(entry: BusEntry, target: [number, number]): void {
    const current: L.LatLng = entry.marker.getLatLng();
    const destination: [number, number] = entry.glide?.target ?? [current.lat, current.lng];
    if (destination[0] === target[0] && destination[1] === target[1]) return;
    const now: number = Date.now();
    const duration: number = entry.bus.glideMilliseconds ?? Math.min(LONGEST_GLIDE_MILLISECONDS, Math.max(SHORTEST_GLIDE_MILLISECONDS, now - entry.movedAt));
    entry.movedAt = now;
    if (!this.group.hasLayer(entry.marker) || Math.abs(current.lat - target[0]) > 0.01 || Math.abs(current.lng - target[1]) > 0.01) {
      entry.glide = null;
      entry.marker.setLatLng(target);
      return;
    }
    entry.glide = { start: current, target, startedAt: now, duration };
    this.glideTimer = this.glideTimer ?? window.setInterval(() => this.advanceGlides(), GLIDE_STEP_MILLISECONDS);
  }

  // Moves every sliding marker one step. One timer serves the whole layer and stops when nothing moves.
  private advanceGlides(): void {
    if (this.isMapZooming) return;
    const now: number = Date.now();
    let isAnyGliding: boolean = false;
    this.entries.forEach((entry: BusEntry) => {
      if (!entry.glide) return;
      const { start, target, startedAt, duration } = entry.glide;
      const progress: number = this.group.hasLayer(entry.marker) ? Math.min(1, (now - startedAt) / duration) : 1;
      entry.marker.setLatLng([start.lat + (target[0] - start.lat) * progress, start.lng + (target[1] - start.lng) * progress]);
      if (progress === 1) entry.glide = null;
      else isAnyGliding = true;
    });
    if (!isAnyGliding) this.stopGlideTimer();
  }

  private stopGlideTimer(): void {
    window.clearInterval(this.glideTimer);
    this.glideTimer = undefined;
  }

  private createPopupHtml(bus: BusPosition): string {
    const color: string = "#8b98a8";
    const ageSeconds: number | null = bus.reportedAt ? Math.max(0, Math.round((Date.now() - bus.reportedAt) / 1000)) : null;
    const rows: Array<[string, string]> = [
      ["Línea", bus.line],
      ["Recorrido", bus.subline],
      ["Origen", toTitleCase(bus.origin)],
      ["Destino", toTitleCase(bus.destination)],
      ["Empresa", bus.company],
      ["Coche", bus.fleetNumber],
      ["Velocidad", bus.speed === null ? "" : `${Math.round(bus.speed)} km/h`],
      ["Rumbo", bus.heading === null ? "" : `${COMPASS_NAMES[Math.round(bus.heading / 45) % 8]} (${Math.round(bus.heading)}°)`],
      ["Último dato", ageSeconds === null ? "" : ageSeconds < 90 ? `hace ${ageSeconds} s` : `hace ${Math.round(ageSeconds / 60)} min`],
    ];
    const tableRows: string = rows
      .filter(([, value]) => value !== "")
      .map(([label, value]) => `<tr><td>${escapeHtml(label)}</td><td>${escapeHtml(value)}</td></tr>`)
      .join("");
    return (
      `<div class="popup"><div class="popup-head"><span class="event-badge" style="--pin-color:${color}">${iconSvgMarkup("bus", 16, 2)}</span>` +
      `<div><div class="eyebrow">Bus</div><div class="popup-title">${escapeHtml(bus.line ? `Línea ${bus.line}${bus.destination ? " → " + toTitleCase(bus.destination) : ""}` : "Bus " + bus.identifier)}</div></div></div>` +
      `<table class="popup-table"><tbody>${tableRows}</tbody></table></div>`
    );
  }
}
