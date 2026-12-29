// The one search box in the top bar (src/components/TopBar.tsx), laid out like the Microsoft Teams search:
// filter chips at the top of the dropdown ("Todo", "Ubicaciones", "Cámaras", "Eventos"), then results grouped
// by kind. "Todo" shows a few of each with a "Ver todas" link that switches to that chip; a chip shows the
// full list of its kind. With an empty box the dropdown shows the operator's recent searches.
//
// Where each kind comes from:
//   - Ubicaciones: streets, numbers, corners ("Rivera y Artigas") and places in Montevideo, from two free
//     services asked in parallel (src/geocoding/placeSearch.ts). Only asked when "Todo" or "Ubicaciones" is selected.
//   - Cámaras: the My Maps cameras, matched locally by name and fields.
//   - Eventos: the shared accidents and stopped vehicles Waze reports right now, matched by street, city or label.
//   - Servicios: everything else the map reads (Omnia controllers in any status, Omnia cameras, Acyclica sensors,
//     traffic-light reports, vía pública works and the other Waze reports). App builds the list (SearchServiceItem),
//     each with the words to match and the map selection to open.
// Picking calls App back: `onPickPlace` (pin and nearest cameras), `onPickCamera` (fly there and open it)
// or `onOpenEvent` (open the event popup).
//
// The API is only asked after a short typing pause, the previous request is cancelled, and answers are
// remembered, so a whole shift of searching stays light on the free service.

import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent, type ReactElement } from "react";
import type { TrackedEvent } from "../../shared/types";
import type { CameraFeature } from "../map/parseKml";
import { resolveAddress, type AddressSuggestion, type ResolvedPlace } from "../geocoding/ideUruguay";
import { searchPlaces } from "../geocoding/placeSearch";
import { resolveSection } from "../geocoding/streetSection";
import { describeEvent, formatTimeAgo } from "../format";
import type { LatitudeLongitude } from "../../shared/types";
import type { MapSelection } from "../map/MapView";
import { Icon } from "../icons";

// One thing of the other sources, ready to search and open (built in App.tsx).
export interface SearchServiceItem {
  key: string;
  // The source, shown under the title: "Omnia", "Cámara Omnia", "Acyclica", "Semáforos", "Vía pública", "Waze".
  sourceLabel: string;
  iconName: string;
  color: string;
  title: string;
  subtitle: string;
  // Every word the operator might type for it (number, corner, status…); matched without accents.
  searchText: string;
  selection: MapSelection;
  coordinates: LatitudeLongitude;
}

interface GlobalSearchProps {
  cameras: CameraFeature[];
  trackedEvents: TrackedEvent[];
  serviceItems: SearchServiceItem[];
  onOpenServiceItem: (item: SearchServiceItem) => void;
  onPickCamera: (camera: CameraFeature) => void;
  onPickPlace: (place: ResolvedPlace) => void;
  onOpenEvent: (eventIdentifier: string) => void;
}

type SearchCategory = "all" | "places" | "cameras" | "events" | "services";

const CATEGORY_CHIPS: Array<{ value: SearchCategory; label: string }> = [
  { value: "all", label: "Todo" },
  { value: "places", label: "Ubicaciones" },
  { value: "cameras", label: "Cámaras" },
  { value: "events", label: "Eventos" },
  { value: "services", label: "Servicios" },
];

// The place services are asked right after the debounce below (the query already waited for the typing pause).
const TYPING_PAUSE_MILLISECONDS: number = 0;
// How long typing must pause before the box searches (cameras, events and places).
const SEARCH_DEBOUNCE_MILLISECONDS: number = 250;
const MINIMUM_PLACE_QUERY_LENGTH: number = 3;
// How many of each kind "Todo" shows before the "Ver todas" link.
const PREVIEW_COUNT: number = 4;
const MAXIMUM_RESULTS_PER_CATEGORY: number = 40;
const RECENT_SEARCHES_STORAGE_KEY: string = "cgm-map-recent-searches";
const MAXIMUM_RECENT_SEARCHES: number = 6;

const PLACE_ICON_BY_KIND: Record<AddressSuggestion["kind"], string> = {
  street: "route",
  address: "map-pin",
  corner: "locate-fixed",
  place: "map-pin",
  section: "route",
};

// Something the operator picked before, kept in this browser so it can be picked again from the empty box.
// A place keeps its suggestion and is resolved again when picked, so long street shapes are not stored.
type RecentSearch =
  | { type: "place"; suggestion: AddressSuggestion }
  | { type: "camera"; identifier: string; name: string }
  | { type: "event"; identifier: string; title: string }
  | { type: "service"; key: string; title: string; sourceLabel: string };

// One row the arrow keys can land on.
type SearchOption =
  | { type: "place"; suggestion: AddressSuggestion }
  | { type: "camera"; camera: CameraFeature }
  | { type: "event"; trackedEvent: TrackedEvent }
  | { type: "service"; item: SearchServiceItem }
  | { type: "recent"; recent: RecentSearch }
  | { type: "see-all"; category: SearchCategory };

function loadRecentSearches(): RecentSearch[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(RECENT_SEARCHES_STORAGE_KEY) || "[]");
    return Array.isArray(stored) ? (stored as RecentSearch[]) : [];
  } catch {
    return [];
  }
}

// A stable key per recent entry, so picking the same thing twice moves it to the top instead of repeating it.
function recentKey(recent: RecentSearch): string {
  if (recent.type === "place") return `place:${recent.suggestion.identifier}`;
  if (recent.type === "service") return `service:${recent.key}`;
  return `${recent.type}:${recent.identifier}`;
}

// Lowercase without accents, so "gonzalez" finds "González".
function normalizeForSearch(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

// Cameras whose name starts with the query rank first, then names that contain it, then the extra fields.
function findCameras(cameras: CameraFeature[], query: string): CameraFeature[] {
  if (!query) return [];
  const scored: Array<[number, CameraFeature]> = [];
  cameras.forEach((camera: CameraFeature) => {
    const name: string = normalizeForSearch(camera.name);
    const extraText: string = normalizeForSearch(camera.extraFields.map(([, value]) => value).join(" "));
    const score: number = name.startsWith(query) ? 0 : name.includes(query) ? 1 : extraText.includes(query) ? 2 : -1;
    if (score >= 0) scored.push([score, camera]);
  });
  return scored
    .sort((first, second) => first[0] - second[0] || first[1].name.localeCompare(second[1].name))
    .slice(0, MAXIMUM_RESULTS_PER_CATEGORY)
    .map(([, camera]) => camera);
}

// Shared events whose street, city, description or label contain the query; active ones first, newest first.
function findEvents(trackedEvents: TrackedEvent[], query: string): TrackedEvent[] {
  if (!query) return [];
  return trackedEvents
    .filter((trackedEvent: TrackedEvent) =>
      normalizeForSearch(`${trackedEvent.label} ${trackedEvent.street} ${trackedEvent.city} ${trackedEvent.description}`).includes(query),
    )
    .sort((first: TrackedEvent, second: TrackedEvent) => Number(second.isActive) - Number(first.isActive) || second.firstSeenAt - first.firstSeenAt)
    .slice(0, MAXIMUM_RESULTS_PER_CATEGORY);
}

// Service items whose title starts with the query rank first, then titles that contain it, then any other word.
function findServiceItems(items: SearchServiceItem[], query: string): SearchServiceItem[] {
  if (!query) return [];
  const scored: Array<[number, SearchServiceItem]> = [];
  items.forEach((item: SearchServiceItem) => {
    const title: string = normalizeForSearch(item.title);
    const score: number = title.startsWith(query) ? 0 : title.includes(query) ? 1 : normalizeForSearch(item.searchText).includes(query) ? 2 : -1;
    if (score >= 0) scored.push([score, item]);
  });
  return scored
    .sort((first, second) => first[0] - second[0] || first[1].title.localeCompare(second[1].title))
    .slice(0, MAXIMUM_RESULTS_PER_CATEGORY)
    .map(([, item]) => item);
}

export function GlobalSearch({ cameras, trackedEvents, serviceItems, onOpenServiceItem, onPickCamera, onPickPlace, onOpenEvent }: GlobalSearchProps): ReactElement {
  const [searchText, setSearchText] = useState<string>("");
  const [category, setCategory] = useState<SearchCategory>("all");
  const [placeSuggestions, setPlaceSuggestions] = useState<AddressSuggestion[]>([]);
  const [isListOpen, setIsListOpen] = useState<boolean>(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);
  const [isLoadingPlaces, setIsLoadingPlaces] = useState<boolean>(false);
  const [isResolvingPlace, setIsResolvingPlace] = useState<boolean>(false);
  const [placeErrorMessage, setPlaceErrorMessage] = useState<string>("");
  const [recentSearches, setRecentSearches] = useState<RecentSearch[]>(loadRecentSearches);
  // Answers already received, by normalised query, so retyping or deleting a letter does not ask again.
  const answerCacheReference = useRef<Map<string, AddressSuggestion[]>>(new Map());
  const inputReference = useRef<HTMLInputElement | null>(null);

  const typedQuery: string = normalizeForSearch(searchText.trim().replace(/\s+/g, " "));
  // Debounce: every search (cameras, events and places) runs on the text once typing pauses for
  // SEARCH_DEBOUNCE_MILLISECONDS, not on every key. Emptying the box applies at once, so the recent searches
  // come back without waiting.
  const [normalizedQuery, setNormalizedQuery] = useState<string>(typedQuery);
  useEffect(() => {
    if (!typedQuery) {
      setNormalizedQuery("");
      return;
    }
    const timer: number = window.setTimeout(() => setNormalizedQuery(typedQuery), SEARCH_DEBOUNCE_MILLISECONDS);
    return () => window.clearTimeout(timer);
  }, [typedQuery]);
  // The box counts as typed in at once (no recent searches while the debounce waits); until the pause the previous
  // results stay, or "Buscando…" shows when there were none.
  const hasText: boolean = typedQuery.length > 0;
  const isWaitingForTypingPause: boolean = typedQuery !== normalizedQuery;
  const shouldSearchPlaces: boolean = category === "all" || category === "places";
  const cameraMatches: CameraFeature[] = useMemo(() => findCameras(cameras, normalizedQuery), [cameras, normalizedQuery]);
  const eventMatches: TrackedEvent[] = useMemo(() => findEvents(trackedEvents, normalizedQuery), [trackedEvents, normalizedQuery]);
  const serviceMatches: SearchServiceItem[] = useMemo(() => findServiceItems(serviceItems, normalizedQuery), [serviceItems, normalizedQuery]);

  // Asks the place services after a short typing pause, only when places are part of the selected chip. The
  // cleanup cancels the timer and any request in flight, so only the newest text can fill "Ubicaciones".
  useEffect(() => {
    setPlaceErrorMessage("");
    if (!shouldSearchPlaces || normalizedQuery.length < MINIMUM_PLACE_QUERY_LENGTH) {
      setPlaceSuggestions([]);
      setIsLoadingPlaces(false);
      return;
    }
    const cachedAnswer: AddressSuggestion[] | undefined = answerCacheReference.current.get(normalizedQuery);
    if (cachedAnswer) {
      setPlaceSuggestions(cachedAnswer);
      setIsLoadingPlaces(false);
      return;
    }
    // Results for the previous text are cleared right away, so they are never shown under the new text.
    const abortController: AbortController = new AbortController();
    setPlaceSuggestions([]);
    setIsLoadingPlaces(true);
    const timer: number = window.setTimeout(() => {
      // The list fills as soon as the faster service answers; the slower one adds to it.
      searchPlaces(normalizedQuery, abortController.signal, (partial: AddressSuggestion[]) => {
        setPlaceSuggestions(partial);
        if (partial.length) setIsLoadingPlaces(false);
      })
        .then((answer: AddressSuggestion[]) => {
          answerCacheReference.current.set(normalizedQuery, answer);
          setPlaceSuggestions(answer);
          setIsLoadingPlaces(false);
        })
        .catch((error: unknown) => {
          if (abortController.signal.aborted) return;
          setPlaceSuggestions([]);
          setIsLoadingPlaces(false);
          setPlaceErrorMessage(error instanceof Error ? error.message : String(error));
        });
    }, TYPING_PAUSE_MILLISECONDS);
    return () => {
      window.clearTimeout(timer);
      abortController.abort();
    };
  }, [normalizedQuery, shouldSearchPlaces]);

  // What each section shows: a preview in "Todo", everything under its own chip, nothing under another chip.
  const visiblePlaces: AddressSuggestion[] = category === "all" ? placeSuggestions.slice(0, PREVIEW_COUNT) : category === "places" ? placeSuggestions : [];
  const visibleCameras: CameraFeature[] = category === "all" ? cameraMatches.slice(0, PREVIEW_COUNT) : category === "cameras" ? cameraMatches : [];
  const visibleEvents: TrackedEvent[] = category === "all" ? eventMatches.slice(0, PREVIEW_COUNT) : category === "events" ? eventMatches : [];
  const visibleServices: SearchServiceItem[] = category === "all" ? serviceMatches.slice(0, PREVIEW_COUNT) : category === "services" ? serviceMatches : [];

  // The rows in display order, which is also the arrow-key order. Sections below render from the same lists.
  const options: SearchOption[] = useMemo(() => {
    if (!hasText) return recentSearches.map((recent: RecentSearch): SearchOption => ({ type: "recent", recent }));
    const list: SearchOption[] = [];
    if (category === "all" && placeSuggestions.length > PREVIEW_COUNT) list.push({ type: "see-all", category: "places" });
    visiblePlaces.forEach((suggestion: AddressSuggestion) => list.push({ type: "place", suggestion }));
    if (category === "all" && cameraMatches.length > PREVIEW_COUNT) list.push({ type: "see-all", category: "cameras" });
    visibleCameras.forEach((camera: CameraFeature) => list.push({ type: "camera", camera }));
    if (category === "all" && eventMatches.length > PREVIEW_COUNT) list.push({ type: "see-all", category: "events" });
    visibleEvents.forEach((trackedEvent: TrackedEvent) => list.push({ type: "event", trackedEvent }));
    if (category === "all" && serviceMatches.length > PREVIEW_COUNT) list.push({ type: "see-all", category: "services" });
    visibleServices.forEach((item: SearchServiceItem) => list.push({ type: "service", item }));
    return list;
    // The visible lists are derived from the dependencies below on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasText, recentSearches, category, placeSuggestions, cameraMatches, eventMatches, serviceMatches]);
  const optionIndexOf = (predicate: (option: SearchOption) => boolean): number => options.findIndex(predicate);

  // Keeps the highlight on a real row when the list shrinks.
  useEffect(() => {
    if (highlightedIndex >= options.length) setHighlightedIndex(Math.max(0, options.length - 1));
  }, [options.length, highlightedIndex]);

  // Remembers a pick at the top of the recent list (most recent first, no duplicates).
  const rememberSearch = (recent: RecentSearch): void => {
    setRecentSearches((previous: RecentSearch[]) => {
      const updated: RecentSearch[] = [recent, ...previous.filter((item: RecentSearch) => recentKey(item) !== recentKey(recent))].slice(0, MAXIMUM_RECENT_SEARCHES);
      localStorage.setItem(RECENT_SEARCHES_STORAGE_KEY, JSON.stringify(updated));
      return updated;
    });
  };

  // Resolves the coordinates of a chosen place, then hands it to App. The text keeps the chosen name.
  const pickPlace = (suggestion: AddressSuggestion): void => {
    setSearchText(suggestion.title);
    setIsListOpen(false);
    setIsResolvingPlace(true);
    rememberSearch({ type: "place", suggestion });
    (suggestion.section ? resolveSection(suggestion) : resolveAddress(suggestion))
      .then((place: ResolvedPlace) => onPickPlace(place))
      .catch((error: unknown) => {
        setPlaceErrorMessage(error instanceof Error ? error.message : String(error));
        setIsListOpen(true);
      })
      .finally(() => setIsResolvingPlace(false));
  };

  const pickCamera = (camera: CameraFeature): void => {
    setSearchText(camera.name);
    setIsListOpen(false);
    rememberSearch({ type: "camera", identifier: camera.identifier, name: camera.name });
    onPickCamera(camera);
  };

  const pickEvent = (trackedEvent: TrackedEvent): void => {
    setSearchText(describeEvent(trackedEvent));
    setIsListOpen(false);
    rememberSearch({ type: "event", identifier: trackedEvent.identifier, title: describeEvent(trackedEvent) });
    onOpenEvent(trackedEvent.identifier);
  };

  const pickService = (item: SearchServiceItem): void => {
    setSearchText(item.title);
    setIsListOpen(false);
    rememberSearch({ type: "service", key: item.key, title: item.title, sourceLabel: item.sourceLabel });
    onOpenServiceItem(item);
  };

  // A recent camera, event or service item may have left the map since; those are skipped quietly.
  const pickRecent = (recent: RecentSearch): void => {
    if (recent.type === "place") pickPlace(recent.suggestion);
    else if (recent.type === "service") {
      const item: SearchServiceItem | undefined = serviceItems.find((candidate: SearchServiceItem) => candidate.key === recent.key);
      if (item) pickService(item);
    }
    else if (recent.type === "camera") {
      const camera: CameraFeature | undefined = cameras.find((item: CameraFeature) => item.identifier === recent.identifier);
      if (camera) pickCamera(camera);
    } else {
      const trackedEvent: TrackedEvent | undefined = trackedEvents.find((item: TrackedEvent) => item.identifier === recent.identifier);
      if (trackedEvent) pickEvent(trackedEvent);
    }
  };

  const chooseCategory = (nextCategory: SearchCategory): void => {
    setCategory(nextCategory);
    setHighlightedIndex(0);
    inputReference.current?.focus();
  };

  const chooseOption = (option: SearchOption): void => {
    if (option.type === "place") pickPlace(option.suggestion);
    else if (option.type === "camera") pickCamera(option.camera);
    else if (option.type === "event") pickEvent(option.trackedEvent);
    else if (option.type === "service") pickService(option.item);
    else if (option.type === "recent") pickRecent(option.recent);
    else chooseCategory(option.category);
  };

  // Arrow keys move the highlight, Enter picks, Escape closes. Tab with the list open moves to the next chip
  // (Shift+Tab to the previous one), so the chips work from the keyboard without leaving the box.
  const handleKeyDown = (keyboardEvent: KeyboardEvent<HTMLInputElement>): void => {
    if (keyboardEvent.key === "ArrowDown" || keyboardEvent.key === "ArrowUp") {
      keyboardEvent.preventDefault();
      setIsListOpen(true);
      const step: number = keyboardEvent.key === "ArrowDown" ? 1 : -1;
      setHighlightedIndex((previous: number) => (options.length ? (previous + step + options.length) % options.length : 0));
    } else if (keyboardEvent.key === "Enter" && options[highlightedIndex]) {
      keyboardEvent.preventDefault();
      chooseOption(options[highlightedIndex]);
    } else if (keyboardEvent.key === "Tab" && isListOpen && hasText) {
      keyboardEvent.preventDefault();
      const currentIndex: number = CATEGORY_CHIPS.findIndex((chip) => chip.value === category);
      const step: number = keyboardEvent.shiftKey ? -1 : 1;
      chooseCategory(CATEGORY_CHIPS[(currentIndex + step + CATEGORY_CHIPS.length) % CATEGORY_CHIPS.length].value);
    } else if (keyboardEvent.key === "Escape") {
      setIsListOpen(false);
      inputReference.current?.blur();
    }
  };

  const isBusy: boolean = isLoadingPlaces || isResolvingPlace;
  const hasPlaceQuery: boolean = normalizedQuery.length >= MINIMUM_PLACE_QUERY_LENGTH;

  // Props for a selectable row. mousedown instead of click so it runs before the input loses focus.
  const rowProps = (option: SearchOption, optionIndex: number) => ({
    role: "option",
    "aria-selected": optionIndex === highlightedIndex,
    className: `search-row ${optionIndex === highlightedIndex ? "is-highlighted" : ""}`,
    onMouseDown: (mouseEvent: ReactMouseEvent) => {
      mouseEvent.preventDefault();
      chooseOption(option);
    },
    onMouseEnter: () => setHighlightedIndex(optionIndex),
  });

  // A section heading with its count; in "Todo" it also offers "Ver todas", which switches to that chip.
  const sectionHeading = (sectionCategory: SearchCategory, title: string, count: number, note: string = ""): ReactElement => {
    const seeAllIndex: number = optionIndexOf((option) => option.type === "see-all" && option.category === sectionCategory);
    return (
      <div className="search-section-title">
        <span className="eyebrow">{title}</span>
        <span className="small muted">{count >= MAXIMUM_RESULTS_PER_CATEGORY ? `${MAXIMUM_RESULTS_PER_CATEGORY}+` : count}</span>
        {note && <span className="small muted">· {note}</span>}
        {seeAllIndex >= 0 && (
          <button
            className={`search-see-all ${seeAllIndex === highlightedIndex ? "is-highlighted" : ""}`}
            onMouseDown={(mouseEvent: ReactMouseEvent) => {
              mouseEvent.preventDefault();
              chooseCategory(sectionCategory);
            }}
            tabIndex={-1}
          >
            Ver todas
          </button>
        )}
      </div>
    );
  };

  const placesSection: ReactElement | null = shouldSearchPlaces ? (
    <section className="search-section">
      {sectionHeading("places", "Ubicaciones", placeSuggestions.length)}
      {!hasPlaceQuery && <div className="search-row is-empty">Escribí al menos 3 letras.</div>}
      {hasPlaceQuery && placeErrorMessage && <div className="search-row is-empty is-error">{placeErrorMessage}</div>}
      {hasPlaceQuery && !placeErrorMessage && placeSuggestions.length === 0 && (
        <div className="search-row is-empty">{isLoadingPlaces || isWaitingForTypingPause ? "Buscando…" : "Sin resultados en Montevideo. Probá \"calle esquina calle\"."}</div>
      )}
      {visiblePlaces.map((suggestion: AddressSuggestion) => {
        const optionIndex: number = optionIndexOf((option) => option.type === "place" && option.suggestion === suggestion);
        return (
          <div key={suggestion.identifier} {...rowProps({ type: "place", suggestion }, optionIndex)}>
            <Icon name={PLACE_ICON_BY_KIND[suggestion.kind]} size={15} />
            <span className="grow">
              <span className="search-row-title">{suggestion.title}</span>
              <span className="small muted">{suggestion.subtitle}</span>
            </span>
          </div>
        );
      })}
    </section>
  ) : null;

  const camerasSection: ReactElement | null =
    category === "all" || category === "cameras" ? (
      <section className="search-section">
        {sectionHeading("cameras", "Cámaras", cameraMatches.length)}
        {cameraMatches.length === 0 && <div className="search-row is-empty">Ninguna cámara con ese nombre.</div>}
        {visibleCameras.map((camera: CameraFeature) => {
          const optionIndex: number = optionIndexOf((option) => option.type === "camera" && option.camera === camera);
          return (
            <div key={camera.identifier} {...rowProps({ type: "camera", camera }, optionIndex)}>
              <span className="camera-suggestion-mark" aria-hidden="true" />
              <span className="grow">
                <span className="search-row-title">{camera.name}</span>
                {camera.layerName && <span className="small muted">{camera.layerName}</span>}
              </span>
            </div>
          );
        })}
      </section>
    ) : null;

  const eventsSection: ReactElement | null =
    category === "all" || category === "events" ? (
      <section className="search-section">
        {sectionHeading("events", "Eventos", eventMatches.length, "activos")}
        {eventMatches.length === 0 && <div className="search-row is-empty">Ningún accidente o vehículo detenido que coincida.</div>}
        {visibleEvents.map((trackedEvent: TrackedEvent) => {
          const optionIndex: number = optionIndexOf((option) => option.type === "event" && option.trackedEvent === trackedEvent);
          return (
            <div key={trackedEvent.identifier} {...rowProps({ type: "event", trackedEvent }, optionIndex)}>
              <span className="search-event-dot" style={{ background: trackedEvent.color }} aria-hidden="true" />
              <span className="grow">
                <span className="search-row-title">{describeEvent(trackedEvent)}</span>
                <span className="small muted">
                  {trackedEvent.isActive ? "Activo" : "Solucionado"} · {formatTimeAgo(trackedEvent.publishedAt || trackedEvent.firstSeenAt)}
                  {trackedEvent.review ? ` · ${trackedEvent.review.status === "confirmed" ? "Visto" : "No ubicable"}` : ""}
                </span>
              </span>
            </div>
          );
        })}
      </section>
    ) : null;

  const servicesSection: ReactElement | null =
    category === "all" || category === "services" ? (
      <section className="search-section">
        {sectionHeading("services", "Servicios", serviceMatches.length, "Omnia, Acyclica, semáforos, vía pública, Waze")}
        {serviceMatches.length === 0 && <div className="search-row is-empty">Ningún controlador, cámara de Omnia, sensor, reporte u obra que coincida.</div>}
        {visibleServices.map((item: SearchServiceItem) => {
          const optionIndex: number = optionIndexOf((option) => option.type === "service" && option.item === item);
          return (
            <div key={item.key} {...rowProps({ type: "service", item }, optionIndex)}>
              <span style={{ color: item.color, display: "inline-flex" }}>
                <Icon name={item.iconName} size={15} />
              </span>
              <span className="grow">
                <span className="search-row-title">{item.title}</span>
                <span className="small muted">
                  {item.sourceLabel}
                  {item.subtitle ? ` · ${item.subtitle}` : ""}
                </span>
              </span>
            </div>
          );
        })}
      </section>
    ) : null;

  // With an empty box: the recent searches, like Teams.
  const recentSection: ReactElement = (
    <section className="search-section">
      <div className="search-section-title">
        <span className="eyebrow">Búsquedas recientes</span>
        {recentSearches.length > 0 && (
          <button
            className="search-see-all"
            tabIndex={-1}
            onMouseDown={(mouseEvent: ReactMouseEvent) => {
              mouseEvent.preventDefault();
              localStorage.removeItem(RECENT_SEARCHES_STORAGE_KEY);
              setRecentSearches([]);
            }}
          >
            Borrar
          </button>
        )}
      </div>
      {recentSearches.length === 0 && <div className="search-row is-empty">Buscá una dirección, una esquina, una cámara, un evento, un controlador o un sensor.</div>}
      {recentSearches.map((recent: RecentSearch, recentIndex: number) => (
        <div key={recentKey(recent)} {...rowProps({ type: "recent", recent }, recentIndex)}>
          <Icon name={recent.type === "place" ? PLACE_ICON_BY_KIND[recent.suggestion.kind] : recent.type === "camera" ? "cctv" : recent.type === "service" ? "layers" : "car-front"} size={15} />
          <span className="grow">
            <span className="search-row-title">{recent.type === "place" ? recent.suggestion.title : recent.type === "camera" ? recent.name : recent.title}</span>
            <span className="small muted">{recent.type === "place" ? recent.suggestion.subtitle : recent.type === "camera" ? "Cámara" : recent.type === "service" ? recent.sourceLabel : "Evento"}</span>
          </span>
          <Icon name="history" size={14} />
        </div>
      ))}
    </section>
  );

  return (
    <div className="global-search">
      <Icon name={isBusy ? "refresh-cw" : "search"} size={16} className={isBusy ? "is-spinning" : ""} />
      <input
        ref={inputReference}
        className="global-search-input"
        type="search"
        placeholder="Buscar dirección, cámara, controlador…"
        value={searchText}
        onChange={(changeEvent) => {
          setSearchText(changeEvent.target.value);
          setIsListOpen(true);
          setHighlightedIndex(0);
        }}
        onFocus={() => setIsListOpen(true)}
        // Closing waits a moment so a click on a row lands before the list disappears.
        onBlur={() => window.setTimeout(() => setIsListOpen(false), 150)}
        onKeyDown={handleKeyDown}
        aria-label="Buscar dirección, esquina, cámara, evento, controlador, sensor u obra"
        role="combobox"
        aria-expanded={isListOpen}
        aria-controls="global-search-results"
        aria-autocomplete="list"
      />
      {/* The browser's own clear cross is tiny and hidden by the CSS; this one is the drawers' close button. */}
      {searchText && (
        <button
          type="button"
          className="icon-button global-search-clear"
          title="Borrar"
          aria-label="Borrar la búsqueda"
          // mousedown keeps the focus in the input, so the list stays open for the next search.
          onMouseDown={(mouseEvent: ReactMouseEvent) => {
            mouseEvent.preventDefault();
            setSearchText("");
            setHighlightedIndex(0);
            inputReference.current?.focus();
          }}
        >
          <Icon name="x" size={16} />
        </button>
      )}
      {isListOpen && (
        <div className="search-results" id="global-search-results" role="listbox">
          {hasText && (
            <div className="search-chips" role="tablist" aria-label="Filtrar resultados">
              {CATEGORY_CHIPS.map((chip) => (
                <button
                  key={chip.value}
                  role="tab"
                  aria-selected={chip.value === category}
                  className={`search-chip ${chip.value === category ? "is-selected" : ""}`}
                  tabIndex={-1}
                  // mousedown keeps the focus in the input, so the list stays open.
                  onMouseDown={(mouseEvent: ReactMouseEvent) => {
                    mouseEvent.preventDefault();
                    chooseCategory(chip.value);
                  }}
                >
                  {chip.label}
                </button>
              ))}
            </div>
          )}
          {hasText && !normalizedQuery ? (
            <div className="search-row is-empty">Buscando…</div>
          ) : hasText ? (
            <>
              {placesSection}
              {camerasSection}
              {eventsSection}
              {servicesSection}
            </>
          ) : (
            recentSection
          )}
        </div>
      )}
    </div>
  );
}
