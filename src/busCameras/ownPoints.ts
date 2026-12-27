// The points an operator adds with a right click on the map to follow the OTTO buses that pass by there. They live only
// in this browser: nobody else sees them, and neither their videos nor their notices leave the computer.
//
// Each point is also handed around as a TrackedEvent (`events`), so the code that follows the accidents and stopped
// vehicles does the same for it: src/busCameras/useIncidentApproaches.ts finds its buses, useBusNotices.ts announces them
// and useIncidentRecordings.ts records them. `isOwnPoint` tells it apart where it matters.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { LatitudeLongitude, TrackedEvent } from "../../shared/types";
import { recordDiagnostic } from "../diagnosticLog";
import { findStreetName } from "../geocoding/streetLookup";
import { deleteRecordingsOf } from "./incidentRecordingStore";
import { OWN_POINT_PREFIX } from "./ownPointIdentifier";

const STORAGE_KEY: string = "cgm-own-points";
export const OWN_POINT_COLOR: string = "#1d4ed8";
export const OWN_POINT_ICON: string = "bell";

export interface OwnPoint {
  identifier: string;
  coordinates: LatitudeLongitude;
  // The nearest street, or "" while it is not known.
  street: string;
  createdAt: number;
}

export interface OwnPoints {
  points: OwnPoint[];
  events: TrackedEvent[];
  // Returns the identifier of the new point.
  add: (coordinates: LatitudeLongitude, street: string) => string;
  // Its videos go with it.
  remove: (identifier: string) => void;
}

function readStoredPoints(): OwnPoint[] {
  try {
    const stored: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "[]");
    return Array.isArray(stored) ? (stored as OwnPoint[]) : [];
  } catch {
    return [];
  }
}

function toEvent(point: OwnPoint): TrackedEvent {
  return {
    identifier: point.identifier,
    // The type asks for one of the two; nothing about a point depends on it.
    kind: "stopped",
    label: "Mi punto",
    iconName: OWN_POINT_ICON,
    color: OWN_POINT_COLOR,
    street: point.street,
    city: "",
    description: "",
    coordinates: point.coordinates,
    publishedAt: point.createdAt,
    firstSeenAt: point.createdAt,
    lastSeenAt: point.createdAt,
    isActive: true,
    endedAt: null,
    review: null,
  };
}

export function useOwnPoints(): OwnPoints {
  const [points, setPoints] = useState<OwnPoint[]>(readStoredPoints);

  // Reads before writing, so a point added in another tab is not lost.
  const change = useCallback((update: (previous: OwnPoint[]) => OwnPoint[]): void => {
    const next: OwnPoint[] = update(readStoredPoints());
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Without storage the points last until the page is closed.
    }
    setPoints(next);
  }, []);
  useEffect(() => {
    const readAgain = (event: StorageEvent): void => {
      if (event.key === STORAGE_KEY) setPoints(readStoredPoints());
    };
    window.addEventListener("storage", readAgain);
    return () => window.removeEventListener("storage", readAgain);
  }, []);

  const add = useCallback((coordinates: LatitudeLongitude, street: string): string => {
    const identifier: string = `${OWN_POINT_PREFIX}${crypto.randomUUID()}`;
    change((previous: OwnPoint[]) => [...previous, { identifier, coordinates, street, createdAt: Date.now() }]);
    // The operator was faster than the search of the street.
    if (!street) {
      findStreetName(coordinates)
        .then((found: string) => found && change((previous: OwnPoint[]) => previous.map((point: OwnPoint) => (point.identifier === identifier ? { ...point, street: found } : point))))
        .catch(() => undefined);
    }
    return identifier;
  }, [change]);

  const remove = useCallback((identifier: string): void => {
    change((previous: OwnPoint[]) => previous.filter((point: OwnPoint) => point.identifier !== identifier));
    deleteRecordingsOf(identifier).catch((error: unknown) => recordDiagnostic(`borrar grabaciones de un punto: ${String(error)}`));
  }, [change]);

  const events: TrackedEvent[] = useMemo(() => points.map(toEvent), [points]);
  return useMemo(() => ({ points, events, add, remove }), [points, events, add, remove]);
}
