// Offline intersections and street sections for the top-bar search (src/geocoding/placeSearch.ts).
//   "25 de mayo y colon"            -> the corner of the two streets
//   "25 de mayo entre colon y solis" -> the stretch of 25 de Mayo between those two corners, drawn on the map
// Both come from the OpenStreetMap corner list shipped with the app (public/data/montevideo-corners.json, see
// placeValidation.ts), so they answer at once and keep working when the IDE Uruguay address service is down.
// The street shape of a section is asked from IDE Uruguay when it answers quickly; otherwise the section is
// drawn as a straight line between its two corners, which is accurate for a single block.

import type { LatitudeLongitude } from "../../shared/types";
import { distanceMeters } from "../map/geometry";
import { cleanStreetName, findOfflineCorners, typedCornerStreets, type OfflineCornerMatch } from "../trafficLights/placeValidation";
import { fetchJson, type AddressSuggestion, type ResolvedPlace } from "./ideUruguay";

// Corners must match the typed names at least this well to be offered.
const MINIMUM_MATCH_SCORE: number = 0.75;
const MAXIMUM_CORNER_SUGGESTIONS: number = 3;
// Candidates per end of a section, and the sane distance between its two ends.
const CANDIDATES_PER_END: number = 5;
const MINIMUM_SECTION_METERS: number = 25;
const MAXIMUM_SECTION_METERS: number = 3000;
// IDE is optional here: when it is slow the straight line is used instead.
const STREET_SHAPE_TIMEOUT_MILLISECONDS: number = 4000;

// The three streets of "A entre B y C" (also "e" before a vowel-initial name).
export interface SectionQuery {
  street: string;
  firstCross: string;
  secondCross: string;
}

export function parseSectionQuery(text: string): SectionQuery | null {
  const match: RegExpMatchArray | null = text.trim().match(/^(.+?)\s+entre\s+(.+?)\s+(?:y|e)\s+(.+)$/i);
  if (!match) return null;
  const [, street, firstCross, secondCross] = match;
  return { street: cleanStreetName(street), firstCross: cleanStreetName(firstCross), secondCross: cleanStreetName(secondCross) };
}

// What is stored in a section suggestion, so picking it (or a recent search) can draw it without searching again.
export interface StreetSectionReference {
  streetName: string;
  from: LatitudeLongitude;
  to: LatitudeLongitude;
}

// A fabricated IDE-shaped candidate: these suggestions are not IDE answers, but share the dropdown's type.
function toCandidate(label: string, coordinates: LatitudeLongitude, type: string): AddressSuggestion["candidate"] {
  return {
    type, address: label, idCalle: 0, idCalleEsq: 0, nomVia: null, departamento: "MONTEVIDEO",
    inmueble: label, portalNumber: 0, letra: null, lat: coordinates[0], lng: coordinates[1],
  };
}

// "A y B": the corners that match, as search suggestions with their coordinates already known.
export async function findCornerSuggestions(text: string): Promise<AddressSuggestion[]> {
  const typedStreets: string[] = typedCornerStreets(text);
  if (typedStreets.length !== 2) return [];
  const matches: OfflineCornerMatch[] = await findOfflineCorners(typedStreets, MAXIMUM_CORNER_SUGGESTIONS, MINIMUM_MATCH_SCORE);
  return matches.map((match: OfflineCornerMatch): AddressSuggestion => ({
    identifier: `corner:${match.coordinates[0].toFixed(5)},${match.coordinates[1].toFixed(5)}`,
    kind: "corner",
    title: match.label,
    subtitle: "Esquina",
    candidate: toCandidate(match.label, match.coordinates, "ESQUINA"),
  }));
}

// "A entre B y C": the section of A between its crossings with B and with C. The pair of corners that lie
// closest together wins, since a long street crosses the same street more than once.
export async function findStreetSections(text: string): Promise<AddressSuggestion[]> {
  const query: SectionQuery | null = parseSectionQuery(text);
  if (!query) return [];
  const [firstEnds, secondEnds] = await Promise.all([
    findOfflineCorners([query.street, query.firstCross], CANDIDATES_PER_END, MINIMUM_MATCH_SCORE),
    findOfflineCorners([query.street, query.secondCross], CANDIDATES_PER_END, MINIMUM_MATCH_SCORE),
  ]);
  let best: { first: OfflineCornerMatch; second: OfflineCornerMatch; meters: number } | null = null;
  firstEnds.forEach((first: OfflineCornerMatch) => {
    secondEnds.forEach((second: OfflineCornerMatch) => {
      const meters: number = distanceMeters(first.coordinates, second.coordinates);
      if (meters < MINIMUM_SECTION_METERS || meters > MAXIMUM_SECTION_METERS) return;
      if (!best || meters < best.meters) best = { first, second, meters };
    });
  });
  const pair = best as { first: OfflineCornerMatch; second: OfflineCornerMatch; meters: number } | null;
  if (!pair) return [];
  const streetName: string = pair.first.names[0];
  const title: string = `${streetName} entre ${pair.first.names[1]} y ${pair.second.names[1]}`;
  const section: StreetSectionReference = { streetName, from: pair.first.coordinates, to: pair.second.coordinates };
  return [
    {
      identifier: `section:${section.from.join(",")}:${section.to.join(",")}`,
      kind: "section",
      title,
      subtitle: "Tramo de calle",
      candidate: toCandidate(title, [(section.from[0] + section.to[0]) / 2, (section.from[1] + section.to[1]) / 2], "TRAMO"),
      section,
    },
  ];
}

interface StreetShapeCandidate {
  type: string;
  idCalle: number;
  departamento: string | null;
}

interface StreetShapeResponse {
  features?: Array<{ geometry: { type: string; coordinates: number[][] | number[][][] } }>;
}

// The street's lines from IDE Uruguay ([latitude, longitude]); empty when it is slow, down or does not know it.
async function fetchStreetLines(streetName: string): Promise<LatitudeLongitude[][]> {
  try {
    const candidates: StreetShapeCandidate[] = await fetchJson<StreetShapeCandidate[]>("candidates", { q: `${streetName}, montevideo`, limit: "5" }, undefined, STREET_SHAPE_TIMEOUT_MILLISECONDS);
    const street: StreetShapeCandidate | undefined = candidates.find((candidate: StreetShapeCandidate) => candidate.type === "CALLE" && (candidate.departamento ?? "").toUpperCase() === "MONTEVIDEO");
    if (!street) return [];
    const shape: StreetShapeResponse = await fetchJson<StreetShapeResponse>("tramosCalle", { idCalle: String(street.idCalle) }, undefined, STREET_SHAPE_TIMEOUT_MILLISECONDS);
    const lines: LatitudeLongitude[][] = [];
    (shape.features ?? []).forEach((feature) => {
      const geometry = feature.geometry;
      const parts: number[][][] = geometry.type === "MultiLineString" ? (geometry.coordinates as number[][][]) : [geometry.coordinates as number[][]];
      parts.forEach((part: number[][]) => lines.push(part.map(([longitude, latitude]: number[]): LatitudeLongitude => [latitude, longitude])));
    });
    return lines;
  } catch {
    return [];
  }
}

// Index of the vertex of `line` nearest to `point`.
function nearestVertexIndex(line: LatitudeLongitude[], point: LatitudeLongitude): { index: number; meters: number } {
  let best: { index: number; meters: number } = { index: 0, meters: Infinity };
  line.forEach((vertex: LatitudeLongitude, index: number) => {
    const meters: number = distanceMeters(vertex, point);
    if (meters < best.meters) best = { index, meters };
  });
  return best;
}

// The part of the street between the two corners, from the line that passes closest to both. Null when no
// single line does (the street is split in pieces there) or the cut would be far longer than the straight way.
function cutBetween(lines: LatitudeLongitude[][], from: LatitudeLongitude, to: LatitudeLongitude): LatitudeLongitude[] | null {
  const straightMeters: number = distanceMeters(from, to);
  let best: { line: LatitudeLongitude[]; cost: number; startIndex: number; endIndex: number } | null = null;
  lines.forEach((line: LatitudeLongitude[]) => {
    const start = nearestVertexIndex(line, from);
    const end = nearestVertexIndex(line, to);
    const cost: number = start.meters + end.meters;
    if (cost < 80 && (!best || cost < best.cost)) best = { line, cost, startIndex: start.index, endIndex: end.index };
  });
  const chosen = best as { line: LatitudeLongitude[]; cost: number; startIndex: number; endIndex: number } | null;
  if (!chosen) return null;
  const [low, high] = chosen.startIndex <= chosen.endIndex ? [chosen.startIndex, chosen.endIndex] : [chosen.endIndex, chosen.startIndex];
  const cut: LatitudeLongitude[] = chosen.line.slice(low, high + 1);
  const ordered: LatitudeLongitude[] = chosen.startIndex <= chosen.endIndex ? cut : [...cut].reverse();
  const cutMeters: number = ordered.reduce((total: number, vertex: LatitudeLongitude, index: number) => (index ? total + distanceMeters(ordered[index - 1], vertex) : 0), 0);
  if (ordered.length < 2 || cutMeters > straightMeters * 2.5 + 100) return null;
  return [from, ...ordered, to];
}

// The map shape of a picked section: the street's own line between the corners when IDE gives it, otherwise
// a straight line. App draws `streetLines` in teal and frames the map around them, like for a whole street.
export async function resolveSection(suggestion: AddressSuggestion): Promise<ResolvedPlace> {
  const section: StreetSectionReference | undefined = suggestion.section;
  if (!section) throw new Error("Ese tramo ya no se puede mostrar.");
  const streetLines: LatitudeLongitude[][] = await fetchStreetLines(section.streetName);
  const cut: LatitudeLongitude[] | null = cutBetween(streetLines, section.from, section.to);
  return {
    title: suggestion.title,
    subtitle: suggestion.subtitle,
    coordinates: [(section.from[0] + section.to[0]) / 2, (section.from[1] + section.to[1]) / 2],
    streetLines: [cut ?? [section.from, section.to]],
  };
}
