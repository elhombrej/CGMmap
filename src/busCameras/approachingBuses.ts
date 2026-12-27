// Works out which buses are on their way to a point of the map, such as a crash. The city's feed says which route
// variant (line and direction) each bus is running, and the transport layer of the Intendencia gives the path of every
// variant that passes by the point (src/transport/transportLines.ts). A bus is on its way when it is on one of those
// paths and has not reached the point yet. src/busCameras/useBusCameras.ts calls `findApproachingBuses`, and
// `findPathOfBus` to draw the route of the bus chosen on the map.

import type { LatitudeLongitude } from "../../shared/types";
import { bearingDegrees, type BusPosition } from "../buses/busLayer";
import { recordRepeatedDiagnostic } from "../diagnosticLog";
import { distanceMeters } from "../map/geometry";
import type { TransportRoutePath } from "../transport/transportLines";

// Farther than this along the route, a bus takes too long to be useful.
const LONGEST_APPROACH_METERS: number = 5000;
// How far from the drawn path a bus or the point can be and still count as on it.
const PATH_TOLERANCE_METERS: number = 80;
// The city's record of what a bus is running is not trusted when it is older than this.
const LONGEST_RECORD_AGE_MILLISECONDS: number = 5 * 60000;
// Without a drawn path: how far the bus's direction may be from pointing at the incident.
const DIRECT_HEADING_TOLERANCE_DEGREES: number = 60;
// Following a bus along its route takes time, and this many are enough to tell which way the routes are drawn.
const ENOUGH_DIRECTION_VOTES: number = 20;

// A place where a path passes near a point.
interface PathPass {
  // Meters from the start of the path.
  distanceAlong: number;
  distanceAway: number;
  // Direction of travel there.
  bearing: number;
}

export function angleBetween(first: number, second: number): number {
  return Math.abs(((first - second + 540) % 360) - 180);
}

// Every place where the path passes near the point, the nearest spot of each. A route that goes out and comes back
// by the same street passes twice.
export function findPasses(path: LatitudeLongitude[], point: LatitudeLongitude): PathPass[] {
  const passes: PathPass[] = [];
  let distanceAlong: number = 0;
  let currentPass: PathPass | null = null;
  for (let index: number = 1; index < path.length; index++) {
    const start: LatitudeLongitude = path[index - 1];
    const end: LatitudeLongitude = path[index];
    const segmentLength: number = distanceMeters(start, end);
    if (segmentLength === 0) continue;
    // The spot of the segment nearest to the point, as a fraction of its length. Longitude is scaled so that both
    // axes measure the same.
    const longitudeScale: number = Math.cos((start[0] * Math.PI) / 180);
    const deltaLatitude: number = end[0] - start[0];
    const deltaLongitude: number = (end[1] - start[1]) * longitudeScale;
    const projection: number = ((point[0] - start[0]) * deltaLatitude + (point[1] - start[1]) * longitudeScale * deltaLongitude) / (deltaLatitude ** 2 + deltaLongitude ** 2);
    const fraction: number = Math.min(1, Math.max(0, projection));
    const distanceAway: number = distanceMeters([start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction], point);
    const bearing: number = bearingDegrees(start, end);
    // Turning back on the same street starts another pass even though the path never left the point's surroundings.
    if (distanceAway > PATH_TOLERANCE_METERS || (currentPass && angleBetween(currentPass.bearing, bearing) > 120)) currentPass = null;
    if (distanceAway <= PATH_TOLERANCE_METERS) {
      const pass: PathPass = { distanceAlong: distanceAlong + segmentLength * fraction, distanceAway, bearing };
      if (!currentPass) {
        currentPass = pass;
        passes.push(currentPass);
      } else if (distanceAway < currentPass.distanceAway) {
        Object.assign(currentPass, pass);
      }
    }
    distanceAlong += segmentLength;
  }
  return passes;
}

// What a bus on its way still has to travel.
export interface BusApproach {
  distanceLeft: number;
  // From the point back to the bus, so that the lines of several buses match where they share a street. Empty when
  // the route has no drawing.
  pathFromPoint: LatitudeLongitude[];
  // The whole route in the direction of travel, and how far from its start the point is. Empty when it has no drawing.
  path: LatitudeLongitude[];
  pointDistance: number;
}

// The stretch of a path between two distances from its start.
export function cutPath(path: LatitudeLongitude[], fromDistance: number, toDistance: number): LatitudeLongitude[] {
  const stretch: LatitudeLongitude[] = [];
  let distanceAlong: number = 0;
  for (let index: number = 1; index < path.length; index++) {
    const start: LatitudeLongitude = path[index - 1];
    const end: LatitudeLongitude = path[index];
    const segmentLength: number = distanceMeters(start, end);
    const segmentEnd: number = distanceAlong + segmentLength;
    if (segmentLength > 0 && segmentEnd >= fromDistance && distanceAlong <= toDistance) {
      const spotAt = (distance: number): LatitudeLongitude => {
        const fraction: number = Math.min(1, Math.max(0, (distance - distanceAlong) / segmentLength));
        return [start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction];
      };
      if (!stretch.length) stretch.push(spotAt(fromDistance));
      stretch.push(spotAt(toDistance));
    }
    distanceAlong = segmentEnd;
  }
  return stretch;
}

// What the bus still has to travel along the path to the point, or null when it is not on its way.
function approachAlongPath(bus: BusPosition, path: LatitudeLongitude[], pointPasses: PathPass[]): BusApproach | null {
  const busPasses: PathPass[] = findPasses(path, bus.coordinates)
    .filter((pass: PathPass) => bus.heading === null || angleBetween(pass.bearing, bus.heading) <= 90)
    .sort((first: PathPass, second: PathPass) => first.distanceAway - second.distanceAway);
  if (!busPasses.length) return null;
  const distancesAhead: number[] = pointPasses.map((pass: PathPass) => pass.distanceAlong - busPasses[0].distanceAlong).filter((distance: number) => distance > 0);
  if (!distancesAhead.length) return null;
  const distanceLeft: number = Math.min(...distancesAhead);
  if (distanceLeft > LONGEST_APPROACH_METERS) return null;
  const startDistance: number = busPasses[0].distanceAlong;
  const pointDistance: number = startDistance + distanceLeft;
  return { distanceLeft, pathFromPoint: cutPath(path, startDistance, pointDistance).reverse(), path, pointDistance };
}

// Whether the paths are drawn against the direction of travel. The layer does not document it, so the buses that
// are moving on those paths decide.
function areAgainstTravel(buses: BusPosition[], findRoutes: (bus: BusPosition) => TransportRoutePath[]): boolean {
  let alongCount: number = 0;
  let againstCount: number = 0;
  buses.forEach((bus: BusPosition) => {
    if (bus.heading === null || !bus.speed || alongCount + againstCount >= ENOUGH_DIRECTION_VOTES) return;
    const heading: number = bus.heading;
    findRoutes(bus).forEach((route: TransportRoutePath) => {
      const passes: PathPass[] = findPasses(route.path, bus.coordinates);
      // A bus where the route goes both ways says nothing.
      if (passes.length !== 1) return;
      const angle: number = angleBetween(passes[0].bearing, heading);
      if (angle < 45) alongCount++;
      if (angle > 135) againstCount++;
    });
  });
  recordRepeatedDiagnostic("sentido de los recorridos", `${alongCount} buses a favor, ${againstCount} en contra`);
  return againstCount >= 3 && againstCount > alongCount * 2;
}

// Returns what is left to the point for every bus on its way to it, by bus identifier. `buses` carry the line
// and variant of the city's feed; `cityBuses` are all the buses of that feed, which help to read the layer.
export function findApproachingBuses(buses: BusPosition[], cityBuses: BusPosition[], routes: TransportRoutePath[], point: LatitudeLongitude): Map<string, BusApproach> {
  const routesByVariant: Map<string, TransportRoutePath[]> = new Map();
  const routesByLine: Map<string, TransportRoutePath[]> = new Map();
  routes.forEach((route: TransportRoutePath) => {
    if (route.variantCode) routesByVariant.set(route.variantCode, [...(routesByVariant.get(route.variantCode) ?? []), route]);
    if (route.lineName) routesByLine.set(route.lineName, [...(routesByLine.get(route.lineName) ?? []), route]);
  });
  // The variant is exact. The line name alone also matches the variants that go another way, so it is only used
  // when the feed and the layer turn out not to share the codes: no bus of the city, on any line, matches.
  const usesVariantCodes: boolean = cityBuses.some((bus: BusPosition) => {
    const matches: TransportRoutePath[] = bus.variantCode ? (routesByVariant.get(bus.variantCode) ?? []) : [];
    return matches.some((route: TransportRoutePath) => route.lineName === bus.line);
  });
  const findRoutes = (bus: BusPosition): TransportRoutePath[] => (usesVariantCodes ? routesByVariant.get(bus.variantCode) : routesByLine.get(bus.line)) ?? [];

  // Only the variant codes tell the two directions of a line apart, so only then can the buses judge the drawing.
  const isReversed: boolean = usesVariantCodes && areAgainstTravel(cityBuses, findRoutes);
  const travelPaths: Map<TransportRoutePath, { path: LatitudeLongitude[]; pointPasses: PathPass[] }> = new Map(
    routes.map((route: TransportRoutePath) => {
      const path: LatitudeLongitude[] = isReversed ? [...route.path].reverse() : route.path;
      return [route, { path, pointPasses: findPasses(path, point) }];
    }),
  );

  const approachesByIdentifier: Map<string, BusApproach> = new Map();
  let matchedCount: number = 0;
  buses.forEach((bus: BusPosition) => {
    const busRoutes: TransportRoutePath[] = findRoutes(bus);
    if (busRoutes.length) matchedCount++;
    // By line name both directions match, so a bus whose direction is unknown could be going either way.
    const canTellDirection: boolean = usesVariantCodes || bus.heading !== null;
    const approaches: BusApproach[] = (canTellDirection ? busRoutes : []).flatMap((route: TransportRoutePath) => {
      const { path, pointPasses } = travelPaths.get(route)!;
      if (path.length > 1) return approachAlongPath(bus, path, pointPasses) ?? [];
      // The server gave no drawing: the bus counts when it heads towards the point.
      const isHeadingThere: boolean = bus.heading !== null && angleBetween(bus.heading, bearingDegrees(bus.coordinates, point)) <= DIRECT_HEADING_TOLERANCE_DEGREES;
      const distanceLeft: number = distanceMeters(bus.coordinates, point);
      return isHeadingThere && distanceLeft <= LONGEST_APPROACH_METERS ? { distanceLeft, pathFromPoint: [], path: [], pointDistance: 0 } : [];
    });
    const [nearestApproach]: BusApproach[] = approaches.sort((first: BusApproach, second: BusApproach) => first.distanceLeft - second.distanceLeft);
    if (nearestApproach) approachesByIdentifier.set(bus.identifier, nearestApproach);
  });
  recordRepeatedDiagnostic(
    "buses hacia el punto",
    `${approachesByIdentifier.size} de ${matchedCount} en esas líneas (${buses.length} con línea conocida); por ${usesVariantCodes ? "variante" : "nombre de línea"}${isReversed ? ", dibujo invertido" : ""}`,
  );
  return approachesByIdentifier;
}

// The path of the variant a bus is running, among the routes that pass by where it is; null when none fits.
// Without a shared variant code, the path of its line that goes the way the bus is heading is used.
export function findPathOfBus(bus: BusPosition, routes: TransportRoutePath[]): LatitudeLongitude[] | null {
  const lineRoutes: TransportRoutePath[] = routes.filter((route: TransportRoutePath) => route.lineName === bus.line && route.path.length > 1);
  const sameVariant: TransportRoutePath | undefined = lineRoutes.find((route: TransportRoutePath) => route.variantCode !== "" && route.variantCode === bus.variantCode);
  if (sameVariant) return sameVariant.path;
  const heading: number | null = bus.heading;
  if (heading === null) return null;
  const goesWithBus = (route: TransportRoutePath): boolean => findPasses(route.path, bus.coordinates).some((pass: PathPass) => angleBetween(pass.bearing, heading) <= 60);
  return lineRoutes.find(goesWithBus)?.path ?? null;
}

// Whether the city's record of a bus is recent enough to know what it is running.
export function hasCurrentLine(cityBus: BusPosition): boolean {
  return Boolean(cityBus.line) && Date.now() - cityBus.reportedAt <= LONGEST_RECORD_AGE_MILLISECONDS;
}
