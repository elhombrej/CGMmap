// Address search for Montevideo through the IDE Uruguay "Buscador de Direcciones" API
// (https://direcciones.ide.uy, run by the Infraestructura de Datos Espaciales del Uruguay). It is free,
// needs no key and allows calls straight from the browser (it answers with Access-Control-Allow-Origin: *).
//
// Two steps, as the API recommends:
//   1. `searchAddresses` calls /candidates while the operator types (GlobalSearch debounces it).
//      Corners and points of interest already carry coordinates; streets and street numbers do not.
//   2. `resolveAddress` runs when a suggestion is picked: /find gives the point of a street number,
//      and for a whole street /tramosCalle gives its shape so the map can draw and frame it.
// src/components/GlobalSearch.tsx calls both and hands the resolved place to App, which shows it on the map.

import type { LatitudeLongitude } from "../../shared/types";
import type { StreetSectionReference } from "./streetSection";

const API_BASE_URL: string = "https://direcciones.ide.uy/api/v1/geocode";
const MONTEVIDEO_DEPARTMENT: string = "MONTEVIDEO";
const MAXIMUM_SUGGESTIONS: number = 8;

// One raw result from /candidates or /find (only the fields this app reads).
interface IdeCandidate {
  type: string; // CALLE, CALLEyPORTAL, ESQUINA, POI, LOCALIDAD, ...
  address: string;
  idCalle: number;
  idCalleEsq: number;
  nomVia: string | null;
  departamento: string | null;
  inmueble: string | null;
  portalNumber: number;
  letra: string | null;
  lat: number;
  lng: number;
}

// A suggestion shown in the dropdown.
export interface AddressSuggestion {
  identifier: string;
  kind: "street" | "address" | "corner" | "place" | "section";
  // Main line, for example "Avenida 18 de Julio 1234" or "Bulevar General Artigas esq. Avenida General Rivera".
  title: string;
  // Second line: what kind of result it is.
  subtitle: string;
  candidate: IdeCandidate;
  // Only for kind "section" ("25 de Mayo entre Colón y Solís", src/geocoding/streetSection.ts): its two corners.
  section?: StreetSectionReference;
}

// A picked suggestion with everything the map needs.
export interface ResolvedPlace {
  title: string;
  subtitle: string;
  coordinates: LatitudeLongitude;
  // For a whole street: its segments, drawn as lines and used to frame the map. Empty for a point.
  streetLines: LatitudeLongitude[][];
}

const KIND_BY_TYPE: Record<string, AddressSuggestion["kind"]> = {
  CALLE: "street",
  CALLEyPORTAL: "address",
  ESQUINA: "corner",
  POI: "place",
};

const SUBTITLE_BY_KIND: Record<AddressSuggestion["kind"], string> = {
  street: "Calle",
  address: "Dirección",
  corner: "Esquina",
  place: "Lugar",
  section: "Tramo de calle",
};

// "AVENIDA 18 DE JULIO 1234, MONTEVIDEO, MONTEVIDEO" -> "Avenida 18 de Julio 1234". The API answers in
// upper case; small connecting words stay lower case so the names read naturally.
const LOWER_CASE_WORDS: Set<string> = new Set(["de", "del", "la", "las", "los", "y", "e", "el", "a"]);
export function toReadableName(upperCaseText: string): string {
  return upperCaseText
    .replace(/,\s*MONTEVIDEO(,\s*MONTEVIDEO)?$/i, "")
    .toLowerCase()
    .split(" ")
    .map((word: string, wordIndex: number) => (wordIndex > 0 && LOWER_CASE_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1)))
    .join(" ")
    .replace(/ Esq /g, " esq. ");
}

// The API only finds corners written with "esquina" ("Rivera esquina Artigas"). Operators often type
// "Rivera y Artigas", so a query with " y " is also tried as a corner. The original is kept as well,
// because street names such as "Treinta y Tres" contain " y ".
function buildQueries(text: string): string[] {
  const trimmedText: string = text.trim().replace(/\s+/g, " ");
  const hasDepartment: boolean = /montevideo/i.test(trimmedText);
  const withDepartment = (query: string): string => (hasDepartment ? query : `${query}, montevideo`);
  const queries: string[] = [withDepartment(trimmedText)];
  const cornerText: string = trimmedText.replace(/\s+(y|e|esq\.?)\s+/i, " esquina ");
  if (cornerText !== trimmedText) queries.unshift(withDepartment(cornerText));
  return queries;
}

// The service usually answers in a tenth of a second but sometimes stalls for many seconds, so each
// request gives up after this long and the operator sees a message instead of an endless "Buscando…".
const REQUEST_TIMEOUT_MILLISECONDS: number = 10000;

// One GET to the API. `signal` lets the caller cancel (newer typing); the timeout cancels it too. Background
// lookups that nobody is waiting on (the traffic-light places) pass a longer `timeoutMilliseconds`.
export async function fetchJson<ResponseBody>(path: string, parameters: Record<string, string>, signal?: AbortSignal, timeoutMilliseconds: number = REQUEST_TIMEOUT_MILLISECONDS): Promise<ResponseBody> {
  const timeoutController: AbortController = new AbortController();
  const timer: number = window.setTimeout(() => timeoutController.abort(), timeoutMilliseconds);
  const cancelWithCaller = (): void => timeoutController.abort();
  signal?.addEventListener("abort", cancelWithCaller);
  try {
    const response: Response = await fetch(`${API_BASE_URL}/${path}?${new URLSearchParams(parameters).toString()}`, { signal: timeoutController.signal });
    if (!response.ok) throw new Error(`El buscador de direcciones respondió con error ${response.status}.`);
    return (await response.json()) as ResponseBody;
  } catch (error) {
    if (signal?.aborted) throw error;
    // A timeout, or a network failure: when the service is overloaded its error pages carry no CORS
    // header, so the browser only reports "Failed to fetch". Both get the same plain message.
    if (timeoutController.signal.aborted || error instanceof TypeError) throw new Error("El buscador de direcciones no responde. Probá de nuevo en un momento.");
    throw error;
  } finally {
    window.clearTimeout(timer);
    signal?.removeEventListener("abort", cancelWithCaller);
  }
}

// Suggestions for what the operator typed, only inside Montevideo, corners first, without duplicates.
// GlobalSearch passes an AbortSignal so a slower, older request cannot overwrite newer suggestions.
export async function searchAddresses(text: string, signal?: AbortSignal): Promise<AddressSuggestion[]> {
  const queries: string[] = buildQueries(text);
  const answers: IdeCandidate[][] = await Promise.all(
    queries.map((query: string) => fetchJson<IdeCandidate[]>("candidates", { q: query, limit: "12" }, signal)),
  );
  const suggestions: AddressSuggestion[] = [];
  const seenTitles: Set<string> = new Set();
  answers.flat().forEach((candidate: IdeCandidate) => {
    const kind: AddressSuggestion["kind"] | undefined = KIND_BY_TYPE[candidate.type];
    // Points of interest (shops, museums, banks…) are not offered: the search is for streets, corners and numbers.
    if (!kind || kind === "place" || (candidate.departamento ?? "").toUpperCase() !== MONTEVIDEO_DEPARTMENT) return;
    const title: string = toReadableName(candidate.address);
    if (seenTitles.has(title)) return;
    seenTitles.add(title);
    suggestions.push({ identifier: `${candidate.type}:${candidate.idCalle}:${candidate.idCalleEsq}:${candidate.portalNumber}:${title}`, kind, title, subtitle: SUBTITLE_BY_KIND[kind], candidate });
  });
  return suggestions.slice(0, MAXIMUM_SUGGESTIONS);
}

// GeoJSON returned by /tramosCalle: each feature is a (Multi)LineString in [longitude, latitude] order.
interface StreetSegmentsResponse {
  features?: Array<{ geometry: { type: string; coordinates: number[][] | number[][][] } }>;
}

// Turns /tramosCalle into Leaflet-ready lines ([latitude, longitude]).
function toStreetLines(response: StreetSegmentsResponse): LatitudeLongitude[][] {
  const lines: LatitudeLongitude[][] = [];
  (response.features ?? []).forEach((feature) => {
    const geometry = feature.geometry;
    const parts: number[][][] = geometry.type === "MultiLineString" ? (geometry.coordinates as number[][][]) : [geometry.coordinates as number[][]];
    parts.forEach((part: number[][]) => lines.push(part.map(([longitude, latitude]: number[]): LatitudeLongitude => [latitude, longitude])));
  });
  return lines;
}

// Gets the coordinates of a picked suggestion (and the street shape for a whole street).
export async function resolveAddress(suggestion: AddressSuggestion): Promise<ResolvedPlace> {
  const { candidate } = suggestion;
  const base = { title: suggestion.title, subtitle: suggestion.subtitle, streetLines: [] as LatitudeLongitude[][] };
  if (suggestion.kind === "street") {
    const [streetAnswer, segments] = await Promise.all([
      fetchJson<IdeCandidate[]>("find", { type: "CALLE", idcalle: String(candidate.idCalle) }),
      fetchJson<StreetSegmentsResponse>("tramosCalle", { idCalle: String(candidate.idCalle) }),
    ]);
    const streetLines: LatitudeLongitude[][] = toStreetLines(segments);
    const point: IdeCandidate | undefined = streetAnswer.find((item: IdeCandidate) => item.lat !== 0);
    const coordinates: LatitudeLongitude | undefined = point ? [point.lat, point.lng] : streetLines[0]?.[0];
    if (!coordinates) throw new Error("La API no devolvió la ubicación de esa calle.");
    return { ...base, coordinates, streetLines };
  }
  if (candidate.lat !== 0 && candidate.lng !== 0) return { ...base, coordinates: [candidate.lat, candidate.lng] };
  const parameters: Record<string, string> = { type: candidate.type, idcalle: String(candidate.idCalle) };
  if (candidate.portalNumber) parameters.portal = String(candidate.portalNumber);
  if (candidate.letra) parameters.letra = candidate.letra;
  if (candidate.idCalleEsq) parameters.idcalleEsq = String(candidate.idCalleEsq);
  const answer: IdeCandidate[] = await fetchJson<IdeCandidate[]>("find", parameters);
  const point: IdeCandidate | undefined = answer.find((item: IdeCandidate) => item.lat !== 0);
  if (!point) throw new Error("Ese número no figura en el padrón de direcciones.");
  return { ...base, coordinates: [point.lat, point.lng] };
}
