// Per-browser preferences (name, base map, layer switches, notification choices), saved in localStorage.
// These are personal conveniences only; everything shared between users lives on the server.
// `usePersistentSettings` is used once in src/App.tsx, which passes values and setters down to the panels.

import { useCallback, useState } from "react";

export interface UserSettings {
  userName: string;
  baseMapName: string;
  isDarkMode: boolean;
  mapView: [number, number, number] | null;
  showCameras: boolean;
  showWaze: boolean;
  watchAccidents: boolean;
  watchStopped: boolean;
  playSound: boolean;
  browserNotifications: boolean;
  seenEventIdentifiers: string[];
}

const STORAGE_KEY: string = "cgm-map-settings-v2";

const DEFAULT_SETTINGS: UserSettings = {
  userName: "",
  baseMapName: "OpenStreetMap",
  // Light (white) theme by default; dark is a choice in the sidebar.
  isDarkMode: false,
  mapView: null,
  showCameras: true,
  showWaze: true,
  watchAccidents: true,
  watchStopped: true,
  playSound: false,
  browserNotifications: false,
  seenEventIdentifiers: [],
};

// Reads the saved settings, falling back to defaults when storage is empty, blocked or corrupt.
function loadSettings(): UserSettings {
  try {
    const saved: Partial<UserSettings> | null = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
    if (saved) return { ...DEFAULT_SETTINGS, ...saved };
  } catch {
    // Private window or blocked storage: use defaults.
  }
  return { ...DEFAULT_SETTINGS };
}

function saveSettings(settings: UserSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
  } catch {
    // Storage unavailable: settings simply do not persist.
  }
}

export type UpdateSettings = (changes: Partial<UserSettings>) => void;

// React state for the settings that also writes every change to localStorage.
export function usePersistentSettings(): [UserSettings, UpdateSettings] {
  const [settings, setSettings] = useState<UserSettings>(loadSettings);
  const updateSettings: UpdateSettings = useCallback((changes: Partial<UserSettings>) => {
    setSettings((previous: UserSettings) => {
      const next: UserSettings = { ...previous, ...changes };
      saveSettings(next);
      return next;
    });
  }, []);
  return [settings, updateSettings];
}
