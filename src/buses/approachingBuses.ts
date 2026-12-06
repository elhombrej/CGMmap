// Which camera buses are heading toward an accident or stopped vehicle, so the operator can open that bus's
// camera and look at the incident as it drives past. src/App.tsx calls `findApproachingCameraBuses` with the
// latest positions from useBusSession (with headings from BusHeadingTracker) and the selected event, and the
// event popup (AlertPopup in src/components/FeaturePopup.tsx) lists the result.
//
// The check is straight-line, not along the streets: a bus counts as approaching when the event lies roughly
// ahead of it (within APPROACH_CONE_DEGREES of its heading). Buses already at the spot count whatever their
// heading. The time is an estimate from the bus's speed, with a city average when it is stopped.

import type { LatitudeLongitude } from "../../shared/types";
import { distanceMeters } from "../map/geometry";
import { bearingDegrees, type BusPosition } from "./busLayer";

// One suggestion for the popup.
export interface ApproachingBus {
  bus: BusPosition;
  distanceMeters: number;
  // Rough minutes until it passes the event; 0 when it is already there.
  etaMinutes: number;
  // "here": within AT_SPOT_METERS. "approaching": the event is ahead. "unknown": close, but no heading yet.
  relation: "here" | "approaching" | "unknown";
}

const SEARCH_RADIUS_METERS: number = 3000;
const AT_SPOT_METERS: number = 200;
// Without a heading a bus is still worth listing if it is this close.
const UNKNOWN_HEADING_RADIUS_METERS: number = 800;
const APPROACH_CONE_DEGREES: number = 50;
// Average Montevideo bus speed with stops, used when the bus is stopped or reports no speed.
const AVERAGE_SPEED_KILOMETERS_PER_HOUR: number = 15;
const MAXIMUM_SUGGESTIONS: number = 5;

// Smallest angle between two compass directions, 0 to 180.
function angleBetween(firstDegrees: number, secondDegrees: number): number {
  return Math.abs(((secondDegrees - firstDegrees + 540) % 360) - 180);
}

// Camera buses that will pass (or are at) the point, soonest first.
export function findApproachingCameraBuses(buses: BusPosition[], point: LatitudeLongitude, options: { maximum?: number; includeUnknownHeading?: boolean } = {}): ApproachingBus[] {
  const { maximum = MAXIMUM_SUGGESTIONS, includeUnknownHeading = true } = options;
  const suggestions: ApproachingBus[] = [];
  buses.forEach((bus: BusPosition) => {
    if (!bus.hasCamera) return;
    const distance: number = distanceMeters(bus.coordinates, point);
    if (distance > SEARCH_RADIUS_METERS) return;
    let relation: ApproachingBus["relation"] | null = null;
    if (distance <= AT_SPOT_METERS) relation = "here";
    else if (bus.heading !== null && angleBetween(bus.heading, bearingDegrees(bus.coordinates, point)) <= APPROACH_CONE_DEGREES) relation = "approaching";
    else if (includeUnknownHeading && bus.heading === null && distance <= UNKNOWN_HEADING_RADIUS_METERS) relation = "unknown";
    if (!relation) return;
    // Streets are not straight lines, so the route is taken as 30% longer than the straight distance.
    const speed: number = bus.speed && bus.speed >= 8 ? bus.speed : AVERAGE_SPEED_KILOMETERS_PER_HOUR;
    const etaMinutes: number = relation === "here" ? 0 : Math.max(1, Math.round((distance * 1.3) / 1000 / speed * 60));
    suggestions.push({ bus, distanceMeters: distance, etaMinutes, relation });
  });
  const relationOrder: Record<ApproachingBus["relation"], number> = { here: 0, approaching: 1, unknown: 2 };
  return suggestions
    .sort((first, second) => relationOrder[first.relation] - relationOrder[second.relation] || first.etaMinutes - second.etaMinutes || first.distanceMeters - second.distanceMeters)
    .slice(0, maximum);
}
