// Place search for the top bar (src/components/GlobalSearch.tsx). Two free services are asked at the same time
// and their answers are merged into one list, without saying where each result came from:
//   - IDE Uruguay (src/geocoding/ideUruguay.ts): official streets, street numbers and corners. Usually answers
//     in a tenth of a second, but sometimes stalls for several seconds.
//   - Photon (https://photon.komoot.io, OpenStreetMap data, no key, open to browsers): places such as
//     shopping centres, schools, hospitals and neighbourhoods. Answers in under a second.
// `onUpdate` receives the merged list each time one of them answers, so the dropdown fills as soon as the
// faster one is back. An error is only reported when both fail.

import { searchAddresses, type AddressSuggestion } from "./ideUruguay";

const PHOTON_URL: string = "https://photon.komoot.io/api/";
// Montevideo as west, south, east, north (Photon's bbox order).
const MONTEVIDEO_BOUNDING_BOX: string = "-56.45,-34.94,-56.03,-34.70";
const MAXIMUM_SUGGESTIONS: number = 10;
const PHOTON_TIMEOUT_MILLISECONDS: number = 6000;

// The fields of a Photon feature that are read here.
interface PhotonFeature {
  geometry: { coordinates: [number, number] };
  properties: {
    osm_id: number;
    osm_key: string;
    osm_value: string;
    name?: string;
    street?: string;
    housenumber?: string;
    district?: string;
    locality?: string;
    city?: string;
    state?: string;
  };
}

// Spanish names for the most common kinds of place, used as the second line when there is no address.
const PLACE_KIND_LABELS: Record<string, string> = {
  suburb: "Barrio", neighbourhood: "Barrio", quarter: "Barrio", hospital: "Hospital", clinic: "Policlínica", school: "Centro educativo",
  university: "Universidad", mall: "Shopping", supermarket: "Supermercado", stadium: "Estadio", park: "Parque", bus_station: "Terminal",
  bus_stop: "Parada", fuel: "Estación de servicio", police: "Policía", fire_station: "Bomberos", hotel: "Hotel", museum: "Museo",
};

// Lower case without accents, so the same place from both services is shown once.
function comparableTitle(title: string): string {
  return title.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/\s+/g, " ").trim();
}

// One Photon feature as a suggestion that already has its coordinates (resolveAddress then returns them as is).
function toSuggestion(feature: PhotonFeature): AddressSuggestion | null {
  const properties = feature.properties;
  if (!properties.name) return null;
  if (properties.state && !/montevideo/i.test(properties.state)) return null;
  const [longitude, latitude] = feature.geometry.coordinates;
  const isStreet: boolean = properties.osm_key === "highway" && !/bus_stop/.test(properties.osm_value);
  const address: string = [properties.street, properties.housenumber].filter(Boolean).join(" ");
  const area: string = properties.district || properties.locality || "";
  const subtitle: string = isStreet
    ? ["Calle", area].filter(Boolean).join(" · ")
    : [address || PLACE_KIND_LABELS[properties.osm_value] || "Lugar", area].filter(Boolean).join(" · ");
  return {
    identifier: `osm:${properties.osm_key}:${properties.osm_id}`,
    kind: "place",
    title: properties.name,
    subtitle,
    candidate: {
      type: "POI", address: properties.name, idCalle: 0, idCalleEsq: 0, nomVia: null, departamento: "MONTEVIDEO",
      inmueble: properties.name, portalNumber: 0, letra: null, lat: latitude, lng: longitude,
    },
  };
}

// Places from Photon inside Montevideo.
async function searchPhoton(text: string, signal: AbortSignal): Promise<AddressSuggestion[]> {
  const timeoutController: AbortController = new AbortController();
  const timer: number = window.setTimeout(() => timeoutController.abort(), PHOTON_TIMEOUT_MILLISECONDS);
  const cancelWithCaller = (): void => timeoutController.abort();
  signal.addEventListener("abort", cancelWithCaller);
  try {
    const query: URLSearchParams = new URLSearchParams({ q: text, bbox: MONTEVIDEO_BOUNDING_BOX, limit: "8" });
    const response: Response = await fetch(`${PHOTON_URL}?${query.toString()}`, { signal: timeoutController.signal });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const answer: { features?: PhotonFeature[] } = await response.json();
    return (answer.features ?? []).map(toSuggestion).filter((suggestion): suggestion is AddressSuggestion => suggestion !== null);
  } finally {
    window.clearTimeout(timer);
    signal.removeEventListener("abort", cancelWithCaller);
  }
}

// Official results first (corners and street numbers are what operators look for most), then places, no repeats.
function mergeSuggestions(officialResults: AddressSuggestion[], placeResults: AddressSuggestion[]): AddressSuggestion[] {
  const seenTitles: Set<string> = new Set();
  const merged: AddressSuggestion[] = [];
  [...officialResults, ...placeResults].forEach((suggestion: AddressSuggestion) => {
    const key: string = comparableTitle(suggestion.title);
    if (seenTitles.has(key)) return;
    seenTitles.add(key);
    merged.push(suggestion);
  });
  return merged.slice(0, MAXIMUM_SUGGESTIONS);
}

// Asks both services in parallel. Resolves with the final merged list; rejects only when both failed.
export async function searchPlaces(text: string, signal: AbortSignal, onUpdate: (suggestions: AddressSuggestion[]) => void): Promise<AddressSuggestion[]> {
  let officialResults: AddressSuggestion[] = [];
  let placeResults: AddressSuggestion[] = [];
  const publish = (): void => {
    if (!signal.aborted) onUpdate(mergeSuggestions(officialResults, placeResults));
  };
  const outcomes: PromiseSettledResult<void>[] = await Promise.allSettled([
    searchAddresses(text, signal).then((answer: AddressSuggestion[]) => {
      officialResults = answer;
      publish();
    }),
    searchPhoton(text, signal).then((answer: AddressSuggestion[]) => {
      placeResults = answer;
      publish();
    }),
  ]);
  if (signal.aborted) throw new DOMException("cancelled", "AbortError");
  if (outcomes.every((outcome: PromiseSettledResult<void>) => outcome.status === "rejected")) {
    const firstFailure = outcomes[0] as PromiseRejectedResult;
    throw firstFailure.reason instanceof Error ? firstFailure.reason : new Error("No se pudo buscar la dirección.");
  }
  return mergeSuggestions(officialResults, placeResults);
}
