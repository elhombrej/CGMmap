// Camera search box with a dropdown of matches. Typing still filters the camera pins on the map
// (App passes the text to MapView), and the dropdown lists the best matches so the operator can
// click one, or pick it with the arrow keys and Enter, to fly to that camera and open its popup.
// src/components/Sidebar.tsx renders this component; App supplies the cameras and `onPickCamera`.

import { useMemo, useState, type KeyboardEvent, type ReactElement } from "react";
import type { CameraFeature } from "../map/parseKml";
import { Icon } from "../icons";

interface CameraSearchProps {
  cameras: CameraFeature[];
  searchText: string;
  onSearchChange: (text: string) => void;
  onPickCamera: (camera: CameraFeature) => void;
}

const MAXIMUM_SUGGESTIONS: number = 8;

// Lowercase without accents, so "gonzalez" finds "González".
function normalizeForSearch(text: string): string {
  return text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
}

export function CameraSearch({ cameras, searchText, onSearchChange, onPickCamera }: CameraSearchProps): ReactElement {
  const [isListOpen, setIsListOpen] = useState<boolean>(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(0);

  // Matches by name first (names that start with the query rank highest), then by the extra My Maps fields.
  const suggestions: CameraFeature[] = useMemo(() => {
    const query: string = normalizeForSearch(searchText.trim());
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
      .slice(0, MAXIMUM_SUGGESTIONS)
      .map(([, camera]) => camera);
  }, [cameras, searchText]);

  const pickCamera = (camera: CameraFeature): void => {
    onPickCamera(camera);
    setIsListOpen(false);
  };

  // Arrow keys move the highlight, Enter picks it, Escape closes the list.
  const handleKeyDown = (keyboardEvent: KeyboardEvent<HTMLInputElement>): void => {
    if (keyboardEvent.key === "ArrowDown" || keyboardEvent.key === "ArrowUp") {
      keyboardEvent.preventDefault();
      setIsListOpen(true);
      const step: number = keyboardEvent.key === "ArrowDown" ? 1 : -1;
      setHighlightedIndex((previous: number) => (suggestions.length ? (previous + step + suggestions.length) % suggestions.length : 0));
    } else if (keyboardEvent.key === "Enter" && suggestions[highlightedIndex]) {
      keyboardEvent.preventDefault();
      pickCamera(suggestions[highlightedIndex]);
    } else if (keyboardEvent.key === "Escape") {
      setIsListOpen(false);
    }
  };

  const isShowingList: boolean = isListOpen && searchText.trim().length > 0;

  return (
    <div className="search-field camera-search">
      <Icon name="search" size={16} />
      <input
        className="text-input"
        type="search"
        placeholder="Buscar cámara por nombre"
        value={searchText}
        onChange={(changeEvent) => {
          onSearchChange(changeEvent.target.value);
          setIsListOpen(true);
          setHighlightedIndex(0);
        }}
        onFocus={() => setIsListOpen(true)}
        // Closing waits a moment so a click on a suggestion lands before the list disappears.
        onBlur={() => window.setTimeout(() => setIsListOpen(false), 150)}
        onKeyDown={handleKeyDown}
        aria-label="Buscar cámara"
        role="combobox"
        aria-expanded={isShowingList}
        aria-controls="camera-suggestions"
        aria-autocomplete="list"
      />
      {isShowingList && (
        <ul className="camera-suggestions" id="camera-suggestions" role="listbox">
          {suggestions.length === 0 && <li className="camera-suggestion is-empty">Sin cámaras con ese nombre</li>}
          {suggestions.map((camera: CameraFeature, suggestionIndex: number) => (
            <li
              key={camera.identifier}
              role="option"
              aria-selected={suggestionIndex === highlightedIndex}
              className={`camera-suggestion ${suggestionIndex === highlightedIndex ? "is-highlighted" : ""}`}
              // mousedown instead of click so it runs before the input loses focus.
              onMouseDown={(mouseEvent) => {
                mouseEvent.preventDefault();
                pickCamera(camera);
              }}
              onMouseEnter={() => setHighlightedIndex(suggestionIndex)}
            >
              <span className="camera-suggestion-mark" aria-hidden="true" />
              <span className="grow">
                <span className="camera-suggestion-name">{camera.name}</span>
                {camera.layerName && <span className="small muted">{camera.layerName}</span>}
              </span>
              <Icon name="map-pin" size={14} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
