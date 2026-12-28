// Which Waze reports the operators cover. The CGM watches Montevideo from its cameras inward, not national
// routes or other departments, so by default the map, the alerts drawer and the notifications only use reports
// near a camera and off the routes. The "Waze" section of the sidebar (src/components/Sidebar.tsx) changes the
// preset; src/App.tsx applies `createWazeAreaFilter` to the Waze feed and to the shared tracked events.
//
// It also handles reports that Waze keeps alive for days (for example a planned work reported as a stopped
// vehicle): accidents and stopped vehicles older than STALE_AFTER_HOURS (12) stop counting as live events. They
// stay on the map as ordinary reports, without blinking and without notifications.

import type { LatitudeLongitude, TrackedEvent, WazeAlertFeature, WazeLineFeature } from "../../shared/types";

// "cameras": near any camera (default). "montevideo": anywhere in the department. "all": everything Waze sends.
export type WazeAreaPreset = "cameras" | "montevideo" | "all";

export const WAZE_AREA_PRESETS: Array<{ value: WazeAreaPreset; label: string }> = [
  { value: "cameras", label: "Cerca de las cámaras (800 m)" },
  { value: "montevideo", label: "Todo Montevideo" },
  { value: "all", label: "Todo lo que manda Waze" },
];

export interface WazeAreaSettings {
  wazeArea: WazeAreaPreset;
  hideWazeRoutes: boolean;
}

// Waze sometimes keeps a report for days (for example a work marked as a stopped vehicle). After this many hours
// an accident or stopped vehicle stays on the map as an ordinary report: no blinking, no notice. Fixed for
// everyone (it used to be a sidebar option).
export const STALE_AFTER_HOURS: number = 12;

// "Cerca de las cámaras": how far from the nearest camera a report may be. Fixed for everyone (it used to be a
// sidebar option).
export const CAMERA_RADIUS_METERS: number = 800;

// Montevideo department, as a box (the Canelones border on the east is the Carrasco creek, about -56.03).
const MONTEVIDEO_BOX = { south: -34.94, north: -34.70, west: -56.45, east: -56.03 };

// National routes and their accesses, by name ("Ruta 8", "R. 101", "Interbalnearia", "Perimetral"...).
const ROUTE_NAME_PATTERN: RegExp = /^\s*(ruta|rta\.?|r\.)\s*\d|interbalnearia|perimetral|^\s*acceso\b/i;
// Waze road classes that are routes: freeway, ramp, primary and minor highway.
const ROUTE_ROAD_TYPES: Set<number> = new Set([3, 4, 6, 7]);

// What App needs: whether a point or report is covered, and whether a priority report is still live.
export interface WazeAreaFilter {
  isPointCovered: (coordinates: LatitudeLongitude) => boolean;
  isAlertCovered: (alert: WazeAlertFeature) => boolean;
  isLineCovered: (line: WazeLineFeature) => boolean;
  isEventCovered: (trackedEvent: TrackedEvent) => boolean;
  isStale: (publishedAt: number, now?: number) => boolean;
}

const METERS_PER_DEGREE_LATITUDE: number = 111320;

// Answers whether a point is within `radius` meters of any camera. Cameras are bucketed in a grid of cells the size of
// the radius, so each check only measures against the cameras of the nine cells around the point. Used by the area
// filter below and, with a shorter radius, by the notices of demoras (src/App.tsx).
export function createCameraProximity(cameraCoordinates: LatitudeLongitude[], radius: number): (coordinates: LatitudeLongitude) => boolean {
  const cellDegrees: number = radius / METERS_PER_DEGREE_LATITUDE;
  const longitudeScale: number = Math.cos((34.9 * Math.PI) / 180);
  const cells: Map<string, LatitudeLongitude[]> = new Map();
  cameraCoordinates.forEach((coordinates: LatitudeLongitude) => {
    const key: string = `${Math.floor(coordinates[0] / cellDegrees)}:${Math.floor((coordinates[1] * longitudeScale) / cellDegrees)}`;
    const cell: LatitudeLongitude[] = cells.get(key) ?? [];
    cell.push(coordinates);
    cells.set(key, cell);
  });

  return ([latitude, longitude]: LatitudeLongitude): boolean => {
    const row: number = Math.floor(latitude / cellDegrees);
    const column: number = Math.floor((longitude * longitudeScale) / cellDegrees);
    for (let rowOffset: number = -1; rowOffset <= 1; rowOffset += 1) {
      for (let columnOffset: number = -1; columnOffset <= 1; columnOffset += 1) {
        const cell: LatitudeLongitude[] | undefined = cells.get(`${row + rowOffset}:${column + columnOffset}`);
        if (!cell) continue;
        for (const [cameraLatitude, cameraLongitude] of cell) {
          const northMeters: number = (latitude - cameraLatitude) * METERS_PER_DEGREE_LATITUDE;
          const eastMeters: number = (longitude - cameraLongitude) * METERS_PER_DEGREE_LATITUDE * longitudeScale;
          if (northMeters * northMeters + eastMeters * eastMeters <= radius * radius) return true;
        }
      }
    }
    return false;
  };
}

// Builds the filter for the current settings and camera list.
export function createWazeAreaFilter(settings: WazeAreaSettings, cameraCoordinates: LatitudeLongitude[]): WazeAreaFilter {
  const isWithinCameraRadius = createCameraProximity(cameraCoordinates, CAMERA_RADIUS_METERS);
  // Until My Maps has loaded there is nothing to measure against; show everything in Montevideo meanwhile.
  const isNearCamera = (coordinates: LatitudeLongitude): boolean => !cameraCoordinates.length || isWithinCameraRadius(coordinates);

  const isInMontevideo = ([latitude, longitude]: LatitudeLongitude): boolean =>
    latitude >= MONTEVIDEO_BOX.south && latitude <= MONTEVIDEO_BOX.north && longitude >= MONTEVIDEO_BOX.west && longitude <= MONTEVIDEO_BOX.east;

  const isPointCovered = (coordinates: LatitudeLongitude): boolean => {
    if (settings.wazeArea === "all") return true;
    if (!isInMontevideo(coordinates)) return false;
    return settings.wazeArea === "montevideo" || isNearCamera(coordinates);
  };

  const isRouteName = (street: string): boolean => settings.hideWazeRoutes && ROUTE_NAME_PATTERN.test(street);

  return {
    isPointCovered,
    isAlertCovered: (alert: WazeAlertFeature): boolean =>
      isPointCovered(alert.coordinates) && !isRouteName(alert.street) && !(settings.hideWazeRoutes && ROUTE_ROAD_TYPES.has(alert.roadType)),
    isLineCovered: (line: WazeLineFeature): boolean => !isRouteName(line.street) && line.coordinates.some(isPointCovered),
    isEventCovered: (trackedEvent: TrackedEvent): boolean => isPointCovered(trackedEvent.coordinates) && !isRouteName(trackedEvent.street),
    isStale: (publishedAt: number, now: number = Date.now()): boolean => publishedAt > 0 && now - publishedAt > STALE_AFTER_HOURS * 3600000,
  };
}
