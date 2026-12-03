// Small distance helper shared by the bus layer (src/buses/busLayer.ts, to skip tiny moves) and the
// address search (src/App.tsx, to list the cameras nearest a searched place).

import type { LatitudeLongitude } from "../../shared/types";

// Straight-line distance in meters. A flat approximation is accurate to well under 1% across Montevideo.
export function distanceMeters([latitude1, longitude1]: LatitudeLongitude, [latitude2, longitude2]: LatitudeLongitude): number {
  const metersPerDegree: number = 111320;
  return Math.hypot((latitude2 - latitude1) * metersPerDegree, (longitude2 - longitude1) * metersPerDegree * Math.cos((latitude1 * Math.PI) / 180));
}
