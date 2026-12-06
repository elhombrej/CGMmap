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
  // The fleet number painted on the bus ("598"), which is how the camera system names it.
  fleetNumber: string;
  company: string;
  coordinates: [number, number];
  line: string;
  origin: string;
  destination: string;
  subline: string;
  speed: number | null;
  reportedAt: number;
  hasCamera: boolean;
  heading: number | null;
}

export interface ParsedBusFeed {
  buses: BusPosition[];
  rawCount: number;
  invalidPositionCount: number;
  sampleKeys: string[];
}

// Buses that carry a live camera (CGM list, 259 vehicles), by company and fleet number.
const CAMERA_BUS_NUMBERS: Record<string, number[]> = {"CUTCSA":[1,4,16,18,30,32,33,34,35,37,50,51,55,57,62,64,78,79,83,87,88,95,102,111,115,117,119,125,127,141,142,146,148,149,160,161,168,185,196,199,202,211,214,236,243,246,247,255,261,263,267,277,292,294,297,307,309,312,313,314,331,340,346,348,350,354,359,361,366,395,405,415,418,419,439,461,470,471,475,476,477,481,483,485,499,507,509,523,524,525,528,533,535,538,546,550,554,555,561,563,571,572,575,579,580,581,582,583,588,589,593,594,595,596,598,599,600,603,604,606,607,609,615,616,618,623,624,627,633,635,636,637,639,640,641,643,645,647,650,657,664,687,800,859,862,869,870,892,1047,1048,1049,1050,1051,1052,1053,1054,1095,1097,1098,1104,1107,1108,1109,1110,1111,1114,2010,2013,2016],"COME":[1,3,7,8,16,18,21,28,29,34,37,51,65,98,100,101,103,105,106,107,116,120],"UCOT":[7,12,14,38,41,50,53,58,62,69,72,93,106,107,108,109,111,112,113,114,115,116,117,125,126,127,155,163],"COETC":[7,8,22,46,52,53,55,63,64,70,79,82,92,93,94,174,175,176,184,186,187,190,193,197,199,203,204,205,206,209,255,273,282,284,285,286,287,288,289,293]};
export const CAMERA_BUS_KEYS: Set<string> = new Set(
  Object.entries(CAMERA_BUS_NUMBERS).flatMap(([company, fleetNumbers]) => fleetNumbers.map((fleetNumber: number) => `${company}-${fleetNumber}`)),
);

// The camera list uses short company names; the feed uses the full ones (for example "COMESA" for "COME").
const CAMERA_LIST_COMPANY_ALIASES: Record<string, string> = { COMESA: "COME" };

// The company name as the camera list writes it.
function cameraListCompanyName(company: string): string {
  const upperCaseName: string = company.toUpperCase();
  return CAMERA_LIST_COMPANY_ALIASES[upperCaseName] ?? upperCaseName;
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
      origin: String(source.origin ?? ""),
      destination: String(source.destination ?? source.destino ?? ""),
      subline: String(source.subline ?? ""),
      speed: speedValue === undefined || speedValue === null ? null : Number(speedValue),
      reportedAt: parseBusTime(source.timestamp ?? source.time ?? source.lastUpdate),
      hasCamera: CAMERA_BUS_KEYS.has(`${cameraListCompanyName(company)}-${fleetNumber}`),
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

// "125 → Playa del Cerro · CUTCSA 598": what a bus is and where it is going, for tooltips and lists.
export function describeBus(bus: BusPosition): string {
  const route: string = bus.line ? `${bus.line}${bus.destination ? ` → ${toTitleCase(bus.destination)}` : ""}` : "";
  return [route, `${bus.company} ${bus.fleetNumber}`].filter(Boolean).join(" · ");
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
  animationToken: number;
}

export class BusLayer {
  private readonly group: L.LayerGroup;
  private readonly entries: Map<string, BusEntry> = new Map();
  private showAllBuses: boolean = false;
  private showCameraBuses: boolean = false;
  // When set, the camera-bus view shows only these buses (the ones heading to the opened event).
  private identifierFilter: Set<string> | null = null;

  constructor(map: L.Map) {
    this.group = L.layerGroup().addTo(map);
  }

  setVisibility(showAllBuses: boolean, showCameraBuses: boolean): void {
    this.showAllBuses = showAllBuses;
    this.showCameraBuses = showCameraBuses;
    this.applyVisibility();
  }

  setIdentifierFilter(identifiers: Set<string> | null): void {
    this.identifierFilter = identifiers;
    this.applyVisibility();
  }

  // Counts for the sidebar switches.
  counts(): { cameraCount: number; allCount: number } {
    let cameraCount: number = 0;
    this.entries.forEach((entry: BusEntry) => {
      if (entry.bus.hasCamera) cameraCount++;
    });
    return { cameraCount, allCount: this.entries.size };
  }

  // Removes every marker so the next session never starts with stale positions.
  clear(): void {
    this.group.clearLayers();
    this.entries.clear();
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
        const marker: L.Marker = L.marker(bus.coordinates, { icon: this.createIcon(bus, angle, isHeadingKnown), zIndexOffset: bus.hasCamera ? 600 : 200 });
        marker.bindPopup(this.createPopupHtml(bus), { maxWidth: 300 });
        marker.bindTooltip(describeBus(bus), { sticky: true });
        this.entries.set(bus.identifier, { marker, bus, angle, isHeadingKnown, animationToken: 0 });
      } else {
        entry.bus = bus;
        entry.marker.getPopup()?.setContent(this.createPopupHtml(bus));
        entry.marker.setTooltipContent(describeBus(bus));
        this.glide(entry, bus.coordinates);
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

  private applyVisibility(): void {
    this.entries.forEach((entry: BusEntry) => {
      const isVisible: boolean = this.showAllBuses || (this.showCameraBuses && entry.bus.hasCamera && (!this.identifierFilter || this.identifierFilter.has(entry.bus.identifier)));
      if (isVisible && !this.group.hasLayer(entry.marker)) this.group.addLayer(entry.marker);
      if (!isVisible && this.group.hasLayer(entry.marker)) this.group.removeLayer(entry.marker);
    });
  }

  private createIcon(bus: BusPosition, angle: number, isHeadingKnown: boolean): L.DivIcon {
    const size: number = bus.hasCamera ? 30 : 20;
    return L.divIcon({
      className: "",
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
      html:
        `<div class="bus-marker ${bus.hasCamera ? "is-camera" : "is-other"}">` +
        `<div class="bus-arrow ${isHeadingKnown ? "" : "is-unknown"}" style="transform:rotate(${angle}deg)">` +
        `<svg viewBox="0 0 24 24"><path class="head" d="M12 2 L21 21 L12 16.5 L3 21 Z"/><circle class="dot" cx="12" cy="12" r="6"/></svg></div>` +
        (bus.hasCamera ? `<span class="camera-mark">${iconSvgMarkup("cctv", 10, 2)}</span>` : "") +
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
      entry.marker.setIcon(this.createIcon(entry.bus, entry.angle, true));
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

  // Slides a marker to its new position over 1.8 s; big jumps (more than about 1 km) move instantly.
  private glide(entry: BusEntry, target: [number, number]): void {
    const start: L.LatLng = entry.marker.getLatLng();
    const token: number = ++entry.animationToken;
    if (Math.abs(start.lat - target[0]) > 0.01 || Math.abs(start.lng - target[1]) > 0.01) {
      entry.marker.setLatLng(target);
      return;
    }
    const startTime: number = performance.now();
    const duration: number = 1800;
    const step = (now: number): void => {
      if (entry.animationToken !== token) return;
      const progress: number = Math.min(1, (now - startTime) / duration);
      entry.marker.setLatLng([start.lat + (target[0] - start.lat) * progress, start.lng + (target[1] - start.lng) * progress]);
      if (progress < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  private createPopupHtml(bus: BusPosition): string {
    const color: string = bus.hasCamera ? "#0f9d8a" : "#8b98a8";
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
      `<div><div class="eyebrow">${bus.hasCamera ? "Bus con cámara" : "Bus"}</div><div class="popup-title">${escapeHtml(bus.line ? `Línea ${bus.line}${bus.destination ? " → " + toTitleCase(bus.destination) : ""}` : "Bus " + bus.identifier)}</div></div></div>` +
      `<table class="popup-table"><tbody>${tableRows}</tbody></table></div>`
    );
  }
}
