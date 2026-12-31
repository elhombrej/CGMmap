// Follows the camera buses that go to each accident, stopped vehicle or unmarked controller, and how far along its route each bus is.
// src/App.tsx passes the positions kept by src/busCameras/useBusCameras.ts and the incidents, and hands the result to
// src/busCameras/useBusNotices.ts, which announces those buses, and to src/busCameras/useIncidentRecordings.ts, which
// records what they see.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude, TrackedEvent } from "../../shared/types";
import type { BusPosition } from "../buses/busLayer";
import { distanceMeters } from "../map/geometry";
import { fetchTransportRoutePaths, type TransportRoutePath } from "../transport/transportLines";
import { findApproachingBuses, type BusApproach } from "./approachingBuses";

// How far from the incident, along its route, a bus starts to count.
export const FARTHEST_APPROACH_METERS: number = 1500;
// A bus that has not reported for this long could be anywhere.
const LONGEST_POSITION_AGE_MILLISECONDS: number = 2 * 60000;
// The buses move little between two checks, and each check follows many routes.
const CHECK_GAP_MILLISECONDS: number = 10000;
const ROUTES_RETRY_MILLISECONDS: number = 5 * 60000;

export interface ApproachingCameraBus {
  bus: BusPosition;
  // Along its route.
  distanceLeft: number;
  // The route in the direction of travel, empty when it has no drawing, and how far from its start the incident is.
  path: LatitudeLongitude[];
  pointDistance: number;
}

export interface IncidentApproaches {
  checkedAt: number;
  // The buses on their way to each incident, nearest first, by the identifier of the incident. An incident whose
  // routes are not known yet is missing.
  busesByIncident: Map<string, ApproachingCameraBus[]>;
}

interface IncidentApproachesOptions {
  isOn: boolean;
  busPositions: BusPosition[];
  // Every bus of the city's feed, which helps to read the routes.
  cityBuses: BusPosition[];
  incidents: TrackedEvent[];
}

const NOTHING_CHECKED: IncidentApproaches = { checkedAt: 0, busesByIncident: new Map() };

export function pointOfIncident(incident: TrackedEvent): LatitudeLongitude {
  return incident.validatedCoordinates ?? incident.coordinates;
}

export function useIncidentApproaches({ isOn, busPositions, cityBuses, incidents }: IncidentApproachesOptions): IncidentApproaches {
  // The routes that pass by each incident, asked for once, one incident after another.
  const [routesByPoint, setRoutesByPoint] = useState<Map<string, TransportRoutePath[]>>(new Map());
  const failedAtByPointReference = useRef<Map<string, number>>(new Map());
  const pointsSignature: string = isOn ? [...new Set(incidents.map((incident: TrackedEvent) => pointOfIncident(incident).join()))].sort().join("|") : "";
  const routesByPointReference = useRef<Map<string, TransportRoutePath[]>>(routesByPoint);
  routesByPointReference.current = routesByPoint;
  useEffect(() => {
    if (!pointsSignature) return;
    let isCancelled: boolean = false;
    const pointNames: string[] = pointsSignature.split("|");
    const load = async (): Promise<void> => {
      for (const pointName of pointNames) {
        const failedAt: number = failedAtByPointReference.current.get(pointName) ?? 0;
        if (routesByPointReference.current.has(pointName) || Date.now() - failedAt < ROUTES_RETRY_MILLISECONDS) continue;
        const [latitude, longitude]: number[] = pointName.split(",").map(Number);
        try {
          const routes: TransportRoutePath[] = await fetchTransportRoutePaths([latitude, longitude]);
          if (isCancelled) return;
          // The points of incidents that are over are dropped here.
          setRoutesByPoint((previous: Map<string, TransportRoutePath[]>) => new Map([...[...previous].filter(([name]) => pointNames.includes(name)), [pointName, routes]]));
        } catch {
          failedAtByPointReference.current.set(pointName, Date.now());
        }
        if (isCancelled) return;
      }
    };
    void load();
    const timer: number = window.setInterval(() => void load(), ROUTES_RETRY_MILLISECONDS);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [pointsSignature]);

  const [approaches, setApproaches] = useState<IncidentApproaches>(NOTHING_CHECKED);
  const lastCheckedAtReference = useRef<number>(0);
  useEffect(() => {
    if (!isOn) {
      setApproaches(NOTHING_CHECKED);
      return;
    }
    const now: number = Date.now();
    if (now - lastCheckedAtReference.current < CHECK_GAP_MILLISECONDS) return;
    lastCheckedAtReference.current = now;
    const buses: BusPosition[] = busPositions.filter((bus: BusPosition) => bus.line && now - bus.reportedAt <= LONGEST_POSITION_AGE_MILLISECONDS);
    const busesByIncident: Map<string, ApproachingCameraBus[]> = new Map();
    incidents.forEach((incident: TrackedEvent) => {
      const point: LatitudeLongitude = pointOfIncident(incident);
      const routes: TransportRoutePath[] | undefined = routesByPoint.get(point.join());
      if (!routes) return;
      // No route is shorter than the straight line, so the buses beyond it need not be followed along theirs.
      const nearbyBuses: BusPosition[] = buses.filter((bus: BusPosition) => distanceMeters(bus.coordinates, point) <= FARTHEST_APPROACH_METERS);
      const found: Map<string, BusApproach> = routes.length && nearbyBuses.length ? findApproachingBuses(nearbyBuses, cityBuses, routes, point) : new Map();
      busesByIncident.set(
        incident.identifier,
        nearbyBuses
          .flatMap((bus: BusPosition) => {
            const approach: BusApproach | undefined = found.get(bus.identifier);
            return approach && approach.distanceLeft <= FARTHEST_APPROACH_METERS ? [{ bus, distanceLeft: approach.distanceLeft, path: approach.path, pointDistance: approach.pointDistance }] : [];
          })
          .sort((first: ApproachingCameraBus, second: ApproachingCameraBus) => first.distanceLeft - second.distanceLeft),
      );
    });
    setApproaches({ checkedAt: now, busesByIncident });
  }, [isOn, busPositions, cityBuses, incidents, routesByPoint]);
  return approaches;
}
