// Works out where a bus is now. Each bus reports its position about once a minute and the report takes up to another
// minute to arrive, so the last one is where the bus was, while its camera shows where it is. Between reports the bus is
// moved along the path of its route at the average speed of its last reports, which already includes the stops.
// src/busCameras/useBusCameras.ts keeps one PositionEstimator and uses it for the buses whose path it knows; the others
// stay where they reported.

import type { LatitudeLongitude } from "../../shared/types";
import { bearingDegrees, type BusPosition } from "../buses/busLayer";
import { recordRepeatedDiagnostic } from "../diagnosticLog";
import { distanceMeters } from "../map/geometry";
import { angleBetween, findPasses } from "./approachingBuses";

// Without news for longer than this the bus waits: the guess would be worth little.
const LONGEST_ESTIMATE_SECONDS: number = 90;
// How much the last minute counts in the average speed. One minute alone says little: it may be all red light or all
// green wave. A bus that did not move counts for more, because it may be parked.
const WEIGHT_PER_MINUTE: number = 0.35;
const STANDING_WEIGHT_PER_MINUTE: number = 0.7;
const STANDING_METERS: number = 20;
// Reports farther apart than this say nothing about the current speed.
const LONGEST_REPORT_GAP_SECONDS: number = 240;
const HIGHEST_SPEED_METERS_PER_SECOND: number = 20;
// Until there are two reports: a bus on the move averages about this part of the speed it reports, because of the stops.
const AVERAGE_PART_OF_SPEED: number = 0.6;
// A guess that went too far waits for the bus to catch up; farther ahead than this, it goes back.
const LONGEST_WAIT_METERS: number = 200;
// A position may move back this much without the bus having started the route again.
const POSITION_ERROR_METERS: number = 40;

interface TrackedBus {
  path: LatitudeLongitude[];
  reportedAt: number;
  // Meters from the start of the path, as reported and as last shown.
  reportedDistance: number;
  shownDistance: number;
  speed: number;
}

export interface EstimatedPosition {
  coordinates: [number, number];
  heading: number;
}

// The spot of a path at a distance from its start, and the direction of travel there.
function findSpot(path: LatitudeLongitude[], distance: number): EstimatedPosition | null {
  let distanceAlong: number = 0;
  let lastSpot: EstimatedPosition | null = null;
  for (let index: number = 1; index < path.length; index++) {
    const start: LatitudeLongitude = path[index - 1];
    const end: LatitudeLongitude = path[index];
    const segmentLength: number = distanceMeters(start, end);
    if (segmentLength === 0) continue;
    const fraction: number = Math.min(1, Math.max(0, (distance - distanceAlong) / segmentLength));
    lastSpot = { coordinates: [start[0] + (end[0] - start[0]) * fraction, start[1] + (end[1] - start[1]) * fraction], heading: bearingDegrees(start, end) };
    distanceAlong += segmentLength;
    if (distance <= distanceAlong) return lastSpot;
  }
  return lastSpot;
}

// How far along the path a reported position is, or null when it is not on it. Where the path passes twice, the pass
// that goes the way of the bus and continues from `previousDistance` is the right one. Also used by
// src/busCameras/videoTrack.ts.
export function measureDistance(path: LatitudeLongitude[], bus: Pick<BusPosition, "coordinates" | "heading">, previousDistance: number | null): number | null {
  const heading: number | null = bus.heading;
  const passes = findPasses(path, bus.coordinates).filter((pass) => heading === null || angleBetween(pass.bearing, heading) <= 90);
  if (!passes.length) return null;
  const cost = (pass: { distanceAlong: number; distanceAway: number }): number => {
    if (previousDistance === null) return pass.distanceAway;
    const advance: number = pass.distanceAlong - previousDistance;
    return advance < -POSITION_ERROR_METERS ? 1e6 - advance : Math.abs(advance);
  };
  return passes.reduce((best, pass) => (cost(pass) < cost(best) ? pass : best)).distanceAlong;
}

export class PositionEstimator {
  private readonly trackedBuses: Map<string, TrackedBus> = new Map();
  // How far the last guesses were from the next report, and how far the last report was, for the dev site's log.
  private readonly errors: Array<{ estimated: number; reported: number }> = [];

  // Where the bus should be at `time`, or null when it is not on the path. `bus` carries its last report.
  estimate(bus: BusPosition, path: LatitudeLongitude[], time: number): EstimatedPosition | null {
    const previous: TrackedBus | undefined = this.trackedBuses.get(bus.identifier);
    const isSamePath: boolean = previous?.path === path;
    let tracked: TrackedBus | undefined = isSamePath ? previous : undefined;
    if (!tracked || bus.reportedAt > tracked.reportedAt) {
      const reportedDistance: number | null = measureDistance(path, bus, tracked?.reportedDistance ?? null);
      if (reportedDistance === null) {
        this.trackedBuses.delete(bus.identifier);
        return null;
      }
      // Another drawing of the route (the incident's and the bus's own are asked for apart) keeps the known speed.
      const firstSpeed: number = previous?.speed ?? ((bus.speed ?? 0) / 3.6) * AVERAGE_PART_OF_SPEED;
      const next: TrackedBus = { path, reportedAt: bus.reportedAt, reportedDistance, shownDistance: tracked?.shownDistance ?? reportedDistance, speed: firstSpeed };
      const gapSeconds: number = tracked ? (bus.reportedAt - tracked.reportedAt) / 1000 : 0;
      const advance: number = tracked ? reportedDistance - tracked.reportedDistance : 0;
      if (tracked && gapSeconds <= LONGEST_REPORT_GAP_SECONDS && advance >= -POSITION_ERROR_METERS) {
        this.recordError(Math.abs(this.distanceAt(tracked, bus.reportedAt) - reportedDistance), Math.abs(advance));
        const weightPerMinute: number = advance < STANDING_METERS && gapSeconds >= 30 ? STANDING_WEIGHT_PER_MINUTE : WEIGHT_PER_MINUTE;
        const weight: number = Math.min(1, (weightPerMinute * gapSeconds) / 60);
        const measuredSpeed: number = Math.min(HIGHEST_SPEED_METERS_PER_SECOND, Math.max(0, advance / gapSeconds));
        next.speed = tracked.speed * (1 - weight) + measuredSpeed * weight;
      }
      tracked = next;
      this.trackedBuses.set(bus.identifier, tracked);
    }
    const distance: number = this.distanceAt(tracked, time);
    // The marker never goes backwards for a small error: it waits.
    const isWaiting: boolean = tracked.shownDistance > distance && tracked.shownDistance - distance <= LONGEST_WAIT_METERS;
    if (!isWaiting) tracked.shownDistance = distance;
    return findSpot(path, tracked.shownDistance);
  }

  private distanceAt(tracked: TrackedBus, time: number): number {
    const seconds: number = Math.min(LONGEST_ESTIMATE_SECONDS, Math.max(0, (time - tracked.reportedAt) / 1000));
    return tracked.reportedDistance + tracked.speed * seconds;
  }

  private recordError(estimated: number, reported: number): void {
    this.errors.push({ estimated, reported });
    if (this.errors.length > 60) this.errors.shift();
    const middle = (values: number[]): number => Math.round(values.sort((first: number, second: number) => first - second)[Math.floor(values.length / 2)]);
    recordRepeatedDiagnostic("posición estimada", `error mediano ${middle(this.errors.map((error) => error.estimated))} m; sin estimar ${middle(this.errors.map((error) => error.reported))} m; ${this.errors.length} informes`);
  }
}
