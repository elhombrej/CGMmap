// Street names for a point on the map, from the IDE Uruguay address service (the same free service as the
// search, see src/geocoding/ideUruguay.ts). Two uses:
//   - `findStreetName`: right-clicking the map shows the name of the street under the pointer (MapView).
//   - `describeLocation`: the event's street and the two corners it is between, for the "Copiar fila"
//     button of the event popup (src/events/eventReportRow.ts builds the Excel row from it).
// /reverse gives the nearest street numbers (with the street id) and /findEsq gives every corner of a street
// with its coordinates; both answer in about a tenth of a second.

import type { LatitudeLongitude } from "../../shared/types";
import { fetchJson, toReadableName } from "./ideUruguay";
import { distanceMeters } from "../map/geometry";
import { findOfflineCornersOnStreet, type OfflineStreetCorner } from "../trafficLights/placeValidation";

// One answer of /reverse or /findEsq (only the fields read here).
interface IdePoint {
  type: string;
  address: string;
  idCalle: number;
  nomVia: string | null;
  lat: number;
  lng: number;
}

// Where an event is: the street and the corners on each side. `crossStreetBefore` alone (and an empty
// `crossStreetAfter`) means the event is at that corner.
export interface StreetLocation {
  streetName: string;
  crossStreetBefore: string;
  crossStreetAfter: string;
}

// An event closer than this to a corner is reported as being at the corner.
const CORNER_DISTANCE_METERS: number = 35;

// Lower case without accents or street-type words, so "Av. Italia" matches "AVENIDA ITALIA".
function simplifyStreetName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\b(avenida|av|bulevar|bv|bvar|calle|camino|cno|rambla|ruta|general|gral|doctor|dr|ingeniero|ing|presidente|pte)\b\.?/g, " ")
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

// True when the two names share a significant word (Waze writes "Av. Italia", IDE "AVENIDA ITALIA").
function namesLookAlike(firstName: string, secondName: string): boolean {
  const firstWords: string[] = simplifyStreetName(firstName).split(" ").filter((word: string) => word.length > 2);
  const secondWords: Set<string> = new Set(simplifyStreetName(secondName).split(" "));
  return firstWords.some((word: string) => secondWords.has(word));
}

// The nearest numbered addresses, closest first.
async function reverseLookup(coordinates: LatitudeLongitude, limit: number): Promise<IdePoint[]> {
  const answer: IdePoint[] = await fetchJson<IdePoint[]>("reverse", { latitud: String(coordinates[0]), longitud: String(coordinates[1]), limit: String(limit) });
  return answer.filter((point: IdePoint) => point.nomVia);
}

// The name of the street closest to a point, readable ("Avenida Italia"), or "" when the service finds none.
export async function findStreetName(coordinates: LatitudeLongitude): Promise<string> {
  const [nearest] = await reverseLookup(coordinates, 1);
  return nearest?.nomVia ? toReadableName(nearest.nomVia) : "";
}

// "COLONIA ESQ ACEVEDO DIAZ, MONTEVIDEO, MONTEVIDEO" -> "Acevedo Diaz".
function crossStreetOf(corner: IdePoint): string {
  const afterCorner: string = corner.address.split(/\sESQ\s/i)[1] ?? "";
  return toReadableName(afterCorner.replace(/,.*$/, "").trim());
}

// How far from the event the offline list looks for corners of its street.
const OFFLINE_CORNER_RADIUS_METERS: number = 400;

// The same answer as `describeLocation`, from the offline OpenStreetMap corner list (the one the top-bar search
// uses): the closest corner of Waze's street, and the closest one on the opposite side. Null when the list has
// no corner of that street nearby.
async function describeLocationOffline(coordinates: LatitudeLongitude, wazeStreetName: string): Promise<StreetLocation | null> {
  if (!wazeStreetName) return null;
  const corners: OfflineStreetCorner[] = await findOfflineCornersOnStreet(coordinates, wazeStreetName, OFFLINE_CORNER_RADIUS_METERS);
  const nearest: OfflineStreetCorner | undefined = corners[0];
  if (!nearest) return null;
  if (nearest.meters <= CORNER_DISTANCE_METERS) return { streetName: nearest.streetName, crossStreetBefore: nearest.crossStreetName, crossStreetAfter: "" };
  const towardNearest: [number, number] = [nearest.coordinates[0] - coordinates[0], nearest.coordinates[1] - coordinates[1]];
  const opposite: OfflineStreetCorner | undefined = corners.find(
    (corner: OfflineStreetCorner) =>
      (corner.coordinates[0] - coordinates[0]) * towardNearest[0] + (corner.coordinates[1] - coordinates[1]) * towardNearest[1] < 0 && corner.crossStreetName !== nearest.crossStreetName,
  );
  return { streetName: nearest.streetName, crossStreetBefore: nearest.crossStreetName, crossStreetAfter: opposite?.crossStreetName ?? "" };
}

// The street of the event and its corners on each side. IDE Uruguay answers first; its answer is trusted when
// it found Waze's street with corners on both sides. Otherwise (IDE picked another street, found only one
// corner, or did not answer) the offline corner list is asked too and the more complete answer wins. This is
// what makes the popup, "Copiar información" and "Copiar fila" agree with the top-bar search.
export async function describeLocation(coordinates: LatitudeLongitude, wazeStreetName: string): Promise<StreetLocation> {
  let online: { location: StreetLocation; isStreetMatched: boolean } | null = null;
  try {
    online = await describeLocationOnline(coordinates, wazeStreetName);
  } catch {
    // IDE down or slow: the offline list decides alone.
  }
  if (online && online.isStreetMatched && online.location.crossStreetBefore && (online.location.crossStreetAfter || !wazeStreetName)) return online.location;
  const offline: StreetLocation | null = await describeLocationOffline(coordinates, wazeStreetName).catch(() => null);
  const completeness = (location: StreetLocation | null): number => (location ? (location.crossStreetBefore ? 1 : 0) + (location.crossStreetAfter ? 1 : 0) : -1);
  if (offline && (!online || !online.isStreetMatched || completeness(offline) > completeness(online.location))) return offline;
  if (online) return online.location;
  throw new Error("sin datos de calles");
}

// IDE Uruguay's answer, preferring the nearby street whose name matches Waze's. `isStreetMatched` is false when
// none matched and the nearest street was taken instead (often the cross street, next to a corner).
async function describeLocationOnline(coordinates: LatitudeLongitude, wazeStreetName: string): Promise<{ location: StreetLocation; isStreetMatched: boolean }> {
  const nearbyAddresses: IdePoint[] = await reverseLookup(coordinates, 10);
  const matchedStreet: IdePoint | undefined = wazeStreetName ? nearbyAddresses.find((point: IdePoint) => namesLookAlike(wazeStreetName, point.nomVia ?? "")) : undefined;
  const isStreetMatched: boolean = Boolean(matchedStreet) || !wazeStreetName;
  const located = (location: StreetLocation): { location: StreetLocation; isStreetMatched: boolean } => ({ location, isStreetMatched });
  const street: IdePoint | undefined = matchedStreet ?? nearbyAddresses[0];
  if (!street?.nomVia) return located({ streetName: wazeStreetName, crossStreetBefore: "", crossStreetAfter: "" });
  const corners: IdePoint[] = (await fetchJson<IdePoint[]>("findEsq", { idcalle: String(street.idCalle) })).filter((corner: IdePoint) => corner.lat && corner.lng);
  const streetName: string = toReadableName(street.nomVia);
  if (!corners.length) return located({ streetName, crossStreetBefore: "", crossStreetAfter: "" });
  const byDistance: Array<{ corner: IdePoint; meters: number }> = corners
    .map((corner: IdePoint) => ({ corner, meters: distanceMeters(coordinates, [corner.lat, corner.lng]) }))
    .sort((first, second) => first.meters - second.meters);
  const nearest = byDistance[0];
  if (nearest.meters <= CORNER_DISTANCE_METERS) return located({ streetName, crossStreetBefore: crossStreetOf(nearest.corner), crossStreetAfter: "" });
  // The other corner is the closest one on the opposite side of the event (the vectors point away from each other).
  const towardNearest: [number, number] = [nearest.corner.lat - coordinates[0], nearest.corner.lng - coordinates[1]];
  const opposite = byDistance.find(
    ({ corner }) => (corner.lat - coordinates[0]) * towardNearest[0] + (corner.lng - coordinates[1]) * towardNearest[1] < 0 && crossStreetOf(corner) !== crossStreetOf(nearest.corner),
  );
  return located({ streetName, crossStreetBefore: crossStreetOf(nearest.corner), crossStreetAfter: opposite ? crossStreetOf(opposite.corner) : "" });
}

// ---- One lookup per place, shared ------------------------------------------------------------------------
// The popup, "Copiar información", "Copiar fila" and the preload of new events (App.tsx) all ask through here,
// so they get the same answer and the services are asked once per place. Failed lookups are forgotten, so
// the next ask tries again.

const MAXIMUM_REMEMBERED_PLACES: number = 300;
const pendingLocations: Map<string, Promise<StreetLocation>> = new Map();
const knownLocations: Map<string, StreetLocation> = new Map();

function locationKey(coordinates: LatitudeLongitude, wazeStreetName: string): string {
  return `${coordinates[0].toFixed(5)},${coordinates[1].toFixed(5)}|${wazeStreetName}`;
}

// The answer, if this place was already looked up in this page; null otherwise. Lets a popup show the corners
// on its first paint for a preloaded event.
export function knownLocation(coordinates: LatitudeLongitude, wazeStreetName: string): StreetLocation | null {
  return knownLocations.get(locationKey(coordinates, wazeStreetName)) ?? null;
}

export function lookUpLocation(coordinates: LatitudeLongitude, wazeStreetName: string): Promise<StreetLocation> {
  const key: string = locationKey(coordinates, wazeStreetName);
  const known: StreetLocation | undefined = knownLocations.get(key);
  if (known) return Promise.resolve(known);
  const pending: Promise<StreetLocation> | undefined = pendingLocations.get(key);
  if (pending) return pending;
  const request: Promise<StreetLocation> = describeLocation(coordinates, wazeStreetName)
    .then((location: StreetLocation) => {
      if (knownLocations.size >= MAXIMUM_REMEMBERED_PLACES) knownLocations.delete(knownLocations.keys().next().value as string);
      knownLocations.set(key, location);
      return location;
    })
    .finally(() => pendingLocations.delete(key));
  pendingLocations.set(key, request);
  return request;
}
