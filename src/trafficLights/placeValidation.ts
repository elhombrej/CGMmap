// Places a hand-typed "Ubicación" from the traffic-light sheet on the map, and says how sure that is.
// src/trafficLights/useTrafficLightReports.ts calls `placeTrafficLightLocations` for every text it has not
// placed before; the answers are kept in localStorage, so each text is looked up once per browser (texts
// that could not be placed are tried again after a day). The lookup runs in the browser because IDE Uruguay
// does not answer requests from Google's servers (Apps Script).
//
// The sheet is full of misspellings ("acevefo dias"), old street names ("Propios"), loose wording ("hacia la
// Rambla", a whole sentence after the corner) and rows with no place at all. So the text is cleaned first
// (old names replaced, names that contain " y " protected), split into its two streets, looked up in IDE
// Uruguay as a corner (or first in the offline OpenStreetMap corner list, which works when IDE is down), and every corner offered is scored by how much its street names resemble the typed
// ones (`scoreCorner`). IDE's first answer is not trusted on its own: for "Belloni y osvaldo Rodriguez" it
// offers "Osiris Rodríguez Castillos" first and the right "Osvaldo Rodríguez" third.
//   "ok"        the corner matches what was typed: drawn on the map
//   "doubtful"  a corner was found but only partly matches: drawn with a dashed outline and a warning
//   "none"      nothing usable: listed under "Sin ubicar" with a link to fix the cell

import type { LatitudeLongitude } from "../../shared/types";
import { fetchJson } from "../geocoding/ideUruguay";

export type PlaceConfidence = "ok" | "doubtful" | "none";

export interface ValidatedPlace {
  coordinates: LatitudeLongitude | null;
  // The official corner, readable ("Avenida 18 de Julio y Acevedo Díaz"), or "" when not placed.
  label: string;
  confidence: PlaceConfidence;
  // 0..1, how well the official names match the typed ones.
  score: number;
  checkedAt: number;
  // How many times this text was looked up without being placed (missing on older saved answers = 1).
  attempts?: number;
}

// Old street names still used by the public, and their current official name. Add more here as they show up.
const OLD_STREET_NAMES: Array<[RegExp, string]> = [
  [/\b(?:bulevar|bvar\.?|blvr\.?|br\.?|bv\.?)?\s*propios\b/gi, "Bulevar Batlle y Ordóñez"],
  [/\b(?:avenida|avda\.?|av\.?)?\s*larra[ñn]aga\b/gi, "Avenida Luis Alberto de Herrera"],
  [/\b(?:calle\s+)?sierra\b/gi, "Avenida Daniel Fernández Crespo"],
];

// Street names that contain " y ", so a text is not split in the middle of them. Matched without accents.
const NAMES_WITH_Y: RegExp[] = [/batlle y ordo[ñn]ez/gi, /treinta y tres/gi, /herrera y obes/gi, /lorenzo y losada/gi, /cuareim y/gi];
const PROTECTED_Y: string = "\u0001";

const MONTEVIDEO_AREA = { south: -34.95, north: -34.69, west: -56.45, east: -56.02 };
const OK_SCORE: number = 0.75;
const DOUBTFUL_SCORE: number = 0.45;
const RETRY_UNPLACED_MILLISECONDS: number = 24 * 3600000;
// A text is looked up at most this many times. Misspelled places ("bulevar y uruguayana") never match, and
// asking again every poll only kept them as "buscando ubicación"; after the last try they stay "sin ubicar",
// with the link to fix the cell. A corrected cell is a new text and gets its own tries.
const MAXIMUM_LOOKUP_ATTEMPTS: number = 3;
// Tries of texts the service did not answer for (they have no saved answer yet), by text.
const ATTEMPTS_STORAGE_KEY: string = "cgm-traffic-light-attempts-v1";
// v2: v1 could hold texts wrongly marked "none" while the address service was failing (6 Dec 2026).
const STORAGE_KEY: string = "cgm-traffic-light-places-v2";
// Lookups running at the same time, to be gentle with the address service.
const PARALLEL_LOOKUPS: number = 2;
// Nobody waits on these lookups, so they may take longer than the search box's 10 seconds when IDE is slow.
const LOOKUP_TIMEOUT_MILLISECONDS: number = 25000;

interface IdeCorner {
  type: string;
  address: string;
  departamento: string | null;
  lat: number;
  lng: number;
}

// Lower case, no accents, single spaces: the cache key of a typed place and the base of every comparison.
export function normalizePlaceText(text: string): string {
  return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim().slice(0, 200);
}

// Words that say what kind of street it is, or join names, and so do not identify the street.
const GENERIC_WORDS: Set<string> = new Set(
  ("avenida av avda bulevar bvar bv br blvr camino cno calle rambla rbla general gral doctor dr presidente pte ingeniero ing " +
    "coronel cnel capitan cap teniente tte arquitecto arq profesor prof mariscal brigadier pasaje senda plaza de del la las los " +
    "el y e esq esquina montevideo rural").split(" "),
);

// "Avda. 18 de Julio" -> ["18", "julio"]: the words that identify a street. Numbers count whatever their
// length, so "1 de Julio" is not taken for "18 de Julio".
function streetTokens(text: string): string[] {
  return normalizePlaceText(text)
    .replace(/[^a-z0-9 ]/g, " ")
    .split(" ")
    .filter((word: string) => (word.length >= 2 || /^\d$/.test(word)) && !GENERIC_WORDS.has(word));
}

// How closely the whole typed name is spelled like the official one (identifying words joined), 0..1. Breaks
// ties between corners that `streetLikeness` scores the same: "Garibaldi" is Garibaldi, not Giribaldi.
function spellingCloseness(typedText: string, officialName: string): number {
  return wordLikeness(streetTokens(typedText).join(""), streetTokens(officialName).join(""));
}

// Edit distance turned into a 0..1 likeness ("acevefo" vs "acevedo" = 0.86).
function wordLikeness(first: string, second: string): number {
  if (first === second) return 1;
  if (!first || !second) return 0;
  const previous: number[] = Array.from({ length: second.length + 1 }, (_value: unknown, column: number) => column);
  for (let row: number = 1; row <= first.length; row++) {
    let diagonal: number = previous[0];
    previous[0] = row;
    for (let column: number = 1; column <= second.length; column++) {
      const above: number = previous[column];
      previous[column] = Math.min(previous[column] + 1, previous[column - 1] + 1, diagonal + (first[row - 1] === second[column - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return 1 - previous[second.length] / Math.max(first.length, second.length);
}

// How well a typed street matches an official one, 0..1. Either side may carry extra words (a sentence after
// the corner, or "Capitán" in the official name), so the best of several comparisons counts, including runs
// of up to four typed words joined together ("villa de moro" against "Villademoros").
function streetLikeness(typedText: string, officialName: string): number {
  const typed: string[] = streetTokens(typedText);
  const official: string[] = streetTokens(officialName);
  if (!typed.length || !official.length) return 0;
  const covered = (from: string[], into: string[]): number =>
    from.filter((word: string) => into.some((other: string) => wordLikeness(word, other) >= 0.75)).length / from.length;
  const officialJoined: string = official.join("");
  const typedWords: string[] = normalizePlaceText(typedText).replace(/[^a-z0-9 ]/g, " ").split(" ").filter(Boolean);
  let runLikeness: number = 0;
  for (let start: number = 0; start < typedWords.length; start++) {
    for (let length: number = 1; length <= 4 && start + length <= typedWords.length; length++) {
      runLikeness = Math.max(runLikeness, wordLikeness(typedWords.slice(start, start + length).join(""), officialJoined));
    }
  }
  return Math.max(covered(typed, official), covered(official, typed), wordLikeness(typed.join(""), officialJoined), runLikeness);
}

// "AVENIDA 18 DE JULIO ESQ ACEVEDO DIAZ, MONTEVIDEO" scored against the typed parts ["18 de julio", "acevedo diaz"].
// Both streets must match (the weaker one decides), in either order.
function scoreCorner(typedParts: string[], address: string): number {
  const names: string[] = address.replace(/,.*$/, "").split(/\s+ESQ\s+/i);
  if (names.length < 2) return 0;
  const [firstName, secondName] = names;
  if (typedParts.length < 2) return Math.max(streetLikeness(typedParts[0], firstName), streetLikeness(typedParts[0], secondName)) * 0.6;
  const [firstTyped, secondTyped] = typedParts;
  return Math.max(
    Math.min(streetLikeness(firstTyped, firstName), streetLikeness(secondTyped, secondName)),
    Math.min(streetLikeness(firstTyped, secondName), streetLikeness(secondTyped, firstName)),
  );
}

// Old names replaced and names with " y " protected, ready to split.
function cleanLocationText(text: string): string {
  let cleaned: string = String(text || "").replace(/\s+/g, " ").trim();
  OLD_STREET_NAMES.forEach(([pattern, currentName]: [RegExp, string]) => {
    cleaned = cleaned.replace(pattern, currentName);
  });
  NAMES_WITH_Y.forEach((pattern: RegExp) => {
    cleaned = cleaned.replace(pattern, (match: string) => match.replace(/ y /i, ` ${PROTECTED_Y} `));
  });
  return cleaned;
}

// "Ciudadela y canelones" -> ["Ciudadela", "canelones"]. Also splits on "esquina", "esq", "hacia", "casi" and "con".
function splitCornerText(cleanedText: string): string[] {
  return cleanedText
    .split(/\s+(?:y|e|esq\.?|esquina|hacia|casi|con)\s+/i)
    .map((part: string) => part.replace(new RegExp(` ${PROTECTED_Y} `, "g"), " y ").trim())
    .filter(Boolean)
    .slice(0, 2);
}

function isInsideMontevideo([latitude, longitude]: LatitudeLongitude): boolean {
  return latitude >= MONTEVIDEO_AREA.south && latitude <= MONTEVIDEO_AREA.north && longitude >= MONTEVIDEO_AREA.west && longitude <= MONTEVIDEO_AREA.east;
}

// "AVENIDA 18 DE JULIO ESQ ACEVEDO DIAZ, MONTEVIDEO" -> "Avenida 18 de Julio y Acevedo Diaz".
function readableCornerName(address: string): string {
  return address
    .replace(/,.*$/, "")
    .split(/\s+ESQ\s+/i)
    .map((name: string) =>
      name
        .toLowerCase()
        .replace(/(^|\s)(\S)/g, (_match: string, space: string, letter: string) => space + letter.toUpperCase())
        .replace(/\s(De|Del|La|Las|Los|Y)\b/g, (word: string) => word.toLowerCase()),
    )
    .join(" y ");
}

// Places one typed location. Returns null when the address service did not answer at all, so the text is
// not remembered as "none" and is tried again on the next poll; a real "nothing matches" is retried after a day.
async function placeOne(text: string): Promise<ValidatedPlace | null> {
  const now: number = Date.now();
  const none: ValidatedPlace = { coordinates: null, label: "", confidence: "none", score: 0, checkedAt: now };
  // Some rows carry coordinates instead of an address: "-56.186347961426; -34.906482696533".
  const numbers: number[] = (text.match(/-?\d{2}\.\d+/g) ?? []).slice(0, 2).map(Number);
  if (numbers.length === 2) {
    const latitude: number | undefined = numbers.find((value: number) => value < -30 && value > -36);
    const longitude: number | undefined = numbers.find((value: number) => value < -53 && value > -59);
    if (latitude && longitude && isInsideMontevideo([latitude, longitude])) {
      return { coordinates: [latitude, longitude], label: "Coordenadas escritas en la planilla", confidence: "ok", score: 1, checkedAt: now };
    }
  }
  const cleaned: string = cleanLocationText(text);
  const typedParts: string[] = splitCornerText(cleaned);
  if (!typedParts.length || !streetTokens(cleaned).length) return none;
  const readableText: string = cleaned.replace(new RegExp(` ${PROTECTED_Y} `, "g"), " y ");
  // The offline corner list answers at once and does not depend on any service: when it is sure, IDE is not asked.
  const offline: CornerCandidate | null = await findOfflineCorner(typedParts);
  if (offline && offline.score >= OK_SCORE) return toValidatedPlace(offline, now);
  const queries: string[] = [];
  if (typedParts.length === 2) queries.push(`${typedParts[0]} esquina ${typedParts[1]}, montevideo`);
  queries.push(`${readableText}, montevideo`);
  let best: CornerCandidate | null = offline;
  // The first query is the corner search ("A esquina B") when the text has two streets. Only an answer to it
  // can prove that the corner does not exist; the plain-text search often answers with streets, not corners.
  let didCornerSearchAnswer: boolean = false;
  for (const [queryIndex, query] of queries.entries()) {
    let corners: IdeCorner[] = [];
    try {
      corners = await fetchJson<IdeCorner[]>("candidates", { q: query, limit: "10" }, undefined, LOOKUP_TIMEOUT_MILLISECONDS);
      if (queryIndex === 0) didCornerSearchAnswer = true;
    } catch {
      // The service stalled or failed: try the next query.
    }
    corners
      .filter((corner: IdeCorner) => corner.type === "ESQUINA" && (corner.departamento ?? "").toUpperCase() === "MONTEVIDEO" && isInsideMontevideo([corner.lat, corner.lng]))
      .forEach((corner: IdeCorner) => {
        const score: number = scoreCorner(typedParts, corner.address);
        if (!best || score > best.score) best = { score, coordinates: [corner.lat, corner.lng], label: readableCornerName(corner.address) };
      });
    if (best && (best as CornerCandidate).score >= OK_SCORE) break;
  }
  const found = best as CornerCandidate | null;
  // Nothing usable and the decisive search never answered: unknown, try again on the next poll.
  if ((!found || found.score < DOUBTFUL_SCORE) && !didCornerSearchAnswer) return null;
  if (!found || found.score < DOUBTFUL_SCORE) return none;
  return toValidatedPlace(found, now);
}

// A corner offered by IDE Uruguay or by the offline list, with its score against the typed text.
interface CornerCandidate {
  score: number;
  coordinates: LatitudeLongitude;
  label: string;
}

function toValidatedPlace(candidate: CornerCandidate, now: number): ValidatedPlace {
  return {
    coordinates: candidate.coordinates,
    label: candidate.label,
    confidence: candidate.score >= OK_SCORE ? "ok" : "doubtful",
    score: Math.round(candidate.score * 100) / 100,
    checkedAt: now,
  };
}

// public/data/montevideo-corners.json: every Montevideo corner from OpenStreetMap, built once from a
// Geofabrik extract (see scripts/build_corners.py). `corners` rows are [first name index, second name index,
// latitude, longitude]. It lets reports be placed while IDE Uruguay is down (it was, on 6 Dec 2026).
interface OfflineCornerFile {
  names: string[];
  corners: Array<[number, number, number, number]>;
}

let offlineCornersRequest: Promise<OfflineCornerFile | null> | null = null;

// Loads the corner list once per page (about 200 KB compressed). A failed load is tried again next time.
function loadOfflineCorners(): Promise<OfflineCornerFile | null> {
  if (!offlineCornersRequest) {
    offlineCornersRequest = fetch(`${import.meta.env.BASE_URL}data/montevideo-corners.json`)
      .then((response: Response) => (response.ok ? (response.json() as Promise<OfflineCornerFile>) : null))
      .catch(() => null)
      .then((file: OfflineCornerFile | null) => {
        if (!file) offlineCornersRequest = null;
        return file;
      });
  }
  return offlineCornersRequest;
}

// One offline corner scored against two typed streets.
export interface OfflineCornerMatch extends CornerCandidate {
  // The official names in the order they were typed: [first typed street, second typed street].
  names: [string, string];
}

// The best offline corners for two typed streets, scored like IDE's answers (`scoreCorner`), best first and
// without repeats. Each street name is compared once per typed street, then every corner is scored from those
// two lists. Used to place sheet reports (`findOfflineCorner`) and by the top-bar search (streetSection.ts).
export async function findOfflineCorners(typedParts: string[], limit: number, minimumScore: number = 0): Promise<OfflineCornerMatch[]> {
  if (typedParts.length !== 2) return [];
  const file: OfflineCornerFile | null = await loadOfflineCorners();
  if (!file) return [];
  const firstLikeness: number[] = file.names.map((name: string) => streetLikeness(typedParts[0], name));
  const secondLikeness: number[] = file.names.map((name: string) => streetLikeness(typedParts[1], name));
  const firstCloseness: number[] = file.names.map((name: string) => spellingCloseness(typedParts[0], name));
  const secondCloseness: number[] = file.names.map((name: string) => spellingCloseness(typedParts[1], name));
  const matches: Array<OfflineCornerMatch & { closeness: number }> = [];
  file.corners.forEach(([firstName, secondName, latitude, longitude]: [number, number, number, number]) => {
    const inTypedOrder: number = Math.min(firstLikeness[firstName], secondLikeness[secondName]);
    const reversed: number = Math.min(firstLikeness[secondName], secondLikeness[firstName]);
    const score: number = Math.max(inTypedOrder, reversed);
    if (score < minimumScore || score <= 0) return;
    const isTypedOrder: boolean = inTypedOrder >= reversed;
    const names: [string, string] = isTypedOrder ? [file.names[firstName], file.names[secondName]] : [file.names[secondName], file.names[firstName]];
    const closeness: number = isTypedOrder ? firstCloseness[firstName] + secondCloseness[secondName] : firstCloseness[secondName] + secondCloseness[firstName];
    matches.push({ score, coordinates: [latitude, longitude], label: `${names[0]} y ${names[1]}`, names, closeness });
  });
  matches.sort((first, second) => second.score - first.score || second.closeness - first.closeness);
  // The same two streets cross again further along: those are different corners and stay in the list.
  return matches.slice(0, limit).map(({ closeness: _closeness, ...match }) => match);
}

// A corner of `streetName` near a point, from the offline list: the corner's position, its distance and the
// name of the street that crosses there. streetLookup.ts uses these when IDE Uruguay cannot say which street
// an event is on (or does not answer), so "Copiar fila" and "Copiar información" still get the corners.
export interface OfflineStreetCorner {
  coordinates: LatitudeLongitude;
  meters: number;
  // The official name of `streetName` in the list, and of the street crossing it.
  streetName: string;
  crossStreetName: string;
}

// Corners of the named street within `radiusMeters` of the point, closest first.
export async function findOfflineCornersOnStreet(point: LatitudeLongitude, streetName: string, radiusMeters: number): Promise<OfflineStreetCorner[]> {
  const file: OfflineCornerFile | null = await loadOfflineCorners();
  if (!file || !streetTokens(streetName).length) return [];
  // Degrees around the point that cover the radius, to skip far corners before measuring.
  const latitudeSpan: number = radiusMeters / 111000;
  const longitudeSpan: number = radiusMeters / (111000 * Math.cos((point[0] * Math.PI) / 180));
  const likenessByName: Map<number, number> = new Map();
  const likeness = (nameIndex: number): number => {
    if (!likenessByName.has(nameIndex)) likenessByName.set(nameIndex, streetLikeness(streetName, file.names[nameIndex]));
    return likenessByName.get(nameIndex) ?? 0;
  };
  const found: OfflineStreetCorner[] = [];
  file.corners.forEach(([firstName, secondName, latitude, longitude]: [number, number, number, number]) => {
    if (Math.abs(latitude - point[0]) > latitudeSpan || Math.abs(longitude - point[1]) > longitudeSpan) return;
    const firstLikeness: number = likeness(firstName);
    const secondLikeness: number = likeness(secondName);
    if (Math.max(firstLikeness, secondLikeness) < OK_SCORE) return;
    const [onStreet, crossing] = firstLikeness >= secondLikeness ? [firstName, secondName] : [secondName, firstName];
    const dLatitude: number = (latitude - point[0]) * 111000;
    const dLongitude: number = (longitude - point[1]) * 111000 * Math.cos((point[0] * Math.PI) / 180);
    const meters: number = Math.hypot(dLatitude, dLongitude);
    if (meters <= radiusMeters) found.push({ coordinates: [latitude, longitude], meters, streetName: file.names[onStreet], crossStreetName: file.names[crossing] });
  });
  return found.sort((first, second) => first.meters - second.meters);
}

// The offline corner that best matches the two typed streets.
async function findOfflineCorner(typedParts: string[]): Promise<CornerCandidate | null> {
  return (await findOfflineCorners(typedParts, 1))[0] ?? null;
}

// "Ciudadela y canelones" -> ["Ciudadela", "canelones"] after the same cleaning the sheet texts get (old street
// names replaced). Empty when the text does not name two streets.
export function typedCornerStreets(text: string): string[] {
  const parts: string[] = splitCornerText(cleanLocationText(text)).map((part: string) => part.replace(new RegExp(PROTECTED_Y, "g"), "y"));
  return parts.length === 2 ? parts : [];
}

// One street name typed on its own, with old names replaced ("Propios" -> "Bulevar Batlle y Ordóñez").
export function cleanStreetName(text: string): string {
  return cleanLocationText(text).replace(new RegExp(PROTECTED_Y, "g"), "y");
}

function readStoredAttempts(): Record<string, number> {
  try {
    return JSON.parse(localStorage.getItem(ATTEMPTS_STORAGE_KEY) || "{}") as Record<string, number>;
  } catch {
    return {};
  }
}

// Keeps only the texts still in the sheet, like the places memory.
function saveStoredAttempts(attempts: Record<string, number>, texts: string[]): void {
  const currentKeys: Set<string> = new Set(texts.map(normalizePlaceText));
  const kept: Record<string, number> = Object.fromEntries(Object.entries(attempts).filter(([key]) => currentKeys.has(key)));
  try {
    localStorage.setItem(ATTEMPTS_STORAGE_KEY, JSON.stringify(kept));
  } catch {
    // Storage unavailable: the tries are counted again from zero next time.
  }
}

function readStoredPlaces(): Record<string, ValidatedPlace> {
  try {
    return JSON.parse(localStorage.getItem(STORAGE_KEY) || "{}") as Record<string, ValidatedPlace>;
  } catch {
    return {};
  }
}

// Places every text (keyed by normalizePlaceText), using and filling the localStorage memory. Texts already
// placed come back at once; new ones are looked up PARALLEL_LOOKUPS at a time (skipped when `shouldLookUpNew`
// is false, which only reads the memory and leaves it untouched). Texts the service did not answer
// for are missing from the result (shown as "buscando ubicación" until a later poll). The memory keeps only the
// texts of this call, so it forgets places that left the sheet's last days and does not grow forever.
export async function placeTrafficLightLocations(
  texts: string[],
  shouldLookUpNew: boolean = true,
  onProgress?: (placesSoFar: Map<string, ValidatedPlace>) => void,
): Promise<Map<string, ValidatedPlace>> {
  const stored: Record<string, ValidatedPlace> = readStoredPlaces();
  const result: Map<string, ValidatedPlace> = new Map();
  const toLookUp: Array<{ key: string; text: string }> = [];
  const now: number = Date.now();
  texts.forEach((text: string) => {
    const key: string = normalizePlaceText(text);
    if (result.has(key) || toLookUp.some((item) => item.key === key)) return;
    const place: ValidatedPlace | undefined = stored[key];
    const canRetry: boolean = Boolean(place) && place?.confidence === "none" && (place.attempts ?? 1) < MAXIMUM_LOOKUP_ATTEMPTS && now - (place?.checkedAt ?? 0) > RETRY_UNPLACED_MILLISECONDS;
    if (place && !canRetry) result.set(key, place);
    else toLookUp.push({ key, text });
  });
  if (!shouldLookUpNew) return result;
  const unansweredAttempts: Record<string, number> = readStoredAttempts();
  // Saved after every batch, so a slow round (the service can take many seconds per lookup) keeps what it
  // found even if the page is closed, and `onProgress` can draw the new pins right away.
  const save = (): void => {
    const kept: Record<string, ValidatedPlace> = {};
    result.forEach((place: ValidatedPlace, key: string) => {
      kept[key] = place;
    });
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(kept));
    } catch {
      // Storage full or blocked: places are looked up again next time.
    }
  };
  for (let start: number = 0; start < toLookUp.length; start += PARALLEL_LOOKUPS) {
    const batch = toLookUp.slice(start, start + PARALLEL_LOOKUPS);
    const places: Array<ValidatedPlace | null> = await Promise.all(batch.map((item) => placeOne(item.text)));
    batch.forEach((item, index: number) => {
      const place: ValidatedPlace | null = places[index];
      const previousAttempts: number = (stored[item.key]?.attempts ?? (stored[item.key] ? 1 : 0)) + (unansweredAttempts[item.key] ?? 0);
      const attempts: number = previousAttempts + 1;
      if (place) {
        delete unansweredAttempts[item.key];
        result.set(item.key, place.confidence === "none" ? { ...place, attempts } : place);
      } else if (attempts >= MAXIMUM_LOOKUP_ATTEMPTS) {
        // The service never answered for this text: give up, as for a text that matches nothing.
        delete unansweredAttempts[item.key];
        result.set(item.key, { coordinates: null, label: "", confidence: "none", score: 0, checkedAt: Date.now(), attempts });
      } else {
        unansweredAttempts[item.key] = attempts - (stored[item.key]?.attempts ?? (stored[item.key] ? 1 : 0));
      }
    });
    saveStoredAttempts(unansweredAttempts, texts);
    save();
    onProgress?.(new Map(result));
  }
  save();
  return result;
}
