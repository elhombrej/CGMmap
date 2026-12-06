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

// The street of the event (preferring the one whose name matches Waze's street) and its corners on each side.
export async function describeLocation(coordinates: LatitudeLongitude, wazeStreetName: string): Promise<StreetLocation> {
  const nearbyAddresses: IdePoint[] = await reverseLookup(coordinates, 10);
  const street: IdePoint | undefined =
    (wazeStreetName ? nearbyAddresses.find((point: IdePoint) => namesLookAlike(wazeStreetName, point.nomVia ?? "")) : undefined) ?? nearbyAddresses[0];
  if (!street?.nomVia) return { streetName: wazeStreetName, crossStreetBefore: "", crossStreetAfter: "" };
  const corners: IdePoint[] = (await fetchJson<IdePoint[]>("findEsq", { idcalle: String(street.idCalle) })).filter((corner: IdePoint) => corner.lat && corner.lng);
  const streetName: string = toReadableName(street.nomVia);
  if (!corners.length) return { streetName, crossStreetBefore: "", crossStreetAfter: "" };
  const byDistance: Array<{ corner: IdePoint; meters: number }> = corners
    .map((corner: IdePoint) => ({ corner, meters: distanceMeters(coordinates, [corner.lat, corner.lng]) }))
    .sort((first, second) => first.meters - second.meters);
  const nearest = byDistance[0];
  if (nearest.meters <= CORNER_DISTANCE_METERS) return { streetName, crossStreetBefore: crossStreetOf(nearest.corner), crossStreetAfter: "" };
  // The other corner is the closest one on the opposite side of the event (the vectors point away from each other).
  const towardNearest: [number, number] = [nearest.corner.lat - coordinates[0], nearest.corner.lng - coordinates[1]];
  const opposite = byDistance.find(
    ({ corner }) => (corner.lat - coordinates[0]) * towardNearest[0] + (corner.lng - coordinates[1]) * towardNearest[1] < 0 && crossStreetOf(corner) !== crossStreetOf(nearest.corner),
  );
  return { streetName, crossStreetBefore: crossStreetOf(nearest.corner), crossStreetAfter: opposite ? crossStreetOf(opposite.corner) : "" };
}
