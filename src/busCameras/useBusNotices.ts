// Notices of camera buses on their way to an incident that nobody has marked yet, early enough to open the camera
// before the bus gets there. src/App.tsx passes the positions kept by src/busCameras/useBusCameras.ts and the pending
// Waze incidents, announces the new notices, and hands the list to "Recientes" in src/components/AlertsDrawer.tsx.
//
// Each incident has one notice at a time, about its nearest bus. It stays until that bus gets there, turns away or
// somebody marks the incident; then the next bus may bring another.

import { useEffect, useMemo, useRef, useState } from "react";
import type { LatitudeLongitude, TrackedEvent } from "../../shared/types";
import type { BusPosition } from "../buses/busLayer";
import { recordDiagnostic } from "../diagnosticLog";
import { recentKeys } from "../hooks/useClearedRecents";
import { distanceMeters } from "../map/geometry";
import { fetchTransportRoutePaths, type TransportRoutePath } from "../transport/transportLines";
import { incidentIdentifiersOf } from "../waze/eventGroups";
import { findApproachingBuses, type BusApproach } from "./approachingBuses";
import { describeRoute, formatDistance } from "./useBusCameras";

// Where a bus is announced, measured along its route. Its position is up to a minute old, so a nearer one may arrive
// before anyone opens the camera: 500 m is about two minutes at city speed, and 1500 m about six.
const NEAREST_NOTICE_METERS: number = 500;
const FARTHEST_NOTICE_METERS: number = 1500;
// A bus that has not reported for this long could be anywhere.
const LONGEST_POSITION_AGE_MILLISECONDS: number = 2 * 60000;
// The buses move little between two checks, and each check follows many routes.
const CHECK_GAP_MILLISECONDS: number = 10000;
// On a busy avenue one bus follows another: the list is updated with each, but the sound and the pop-up wait this long.
const ANNOUNCEMENT_GAP_MILLISECONDS: number = 10 * 60000;
const ROUTES_RETRY_MILLISECONDS: number = 5 * 60000;

export interface BusNotice {
  // One per report of the incident (src/hooks/useClearedRecents.ts); the first names the notice.
  keys: string[];
  incident: TrackedEvent;
  busIdentifier: string;
  busLabel: string;
  // "409 → Hospital"
  route: string;
  // "1,2 km"
  distance: string;
  createdAt: number;
}

interface BusNoticesOptions {
  isOn: boolean;
  busPositions: BusPosition[];
  // Every bus of the city's feed, which helps to read the routes.
  cityBuses: BusPosition[];
  // The incidents that nobody has marked.
  pendingIncidents: TrackedEvent[];
  // Receives the notices that deserve a pop-up and a sound. Must be stable.
  onAnnounce: (notices: BusNotice[]) => void;
}

const NO_NOTICES: BusNotice[] = [];

export function pointOfIncident(incident: TrackedEvent): LatitudeLongitude {
  return incident.validatedCoordinates ?? incident.coordinates;
}

export function useBusNotices({ isOn, busPositions, cityBuses, pendingIncidents, onAnnounce }: BusNoticesOptions): BusNotice[] {
  const [notices, setNotices] = useState<BusNotice[]>(NO_NOTICES);

  // The routes that pass by each incident, asked for once, one incident after another.
  const [routesByPoint, setRoutesByPoint] = useState<Map<string, TransportRoutePath[]>>(new Map());
  const failedAtByPointReference = useRef<Map<string, number>>(new Map());
  const pointsSignature: string = isOn ? [...new Set(pendingIncidents.map((incident: TrackedEvent) => pointOfIncident(incident).join()))].sort().join("|") : "";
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

  const lastCheckedAtReference = useRef<number>(0);
  const noticesReference = useRef<BusNotice[]>(NO_NOTICES);
  // When each report was last announced.
  const announcedAtReference = useRef<Map<string, number>>(new Map());
  useEffect(() => {
    if (!isOn) {
      noticesReference.current = NO_NOTICES;
      setNotices(NO_NOTICES);
      return;
    }
    const now: number = Date.now();
    if (now - lastCheckedAtReference.current < CHECK_GAP_MILLISECONDS) return;
    lastCheckedAtReference.current = now;
    const buses: BusPosition[] = busPositions.filter((bus: BusPosition) => bus.line && now - bus.reportedAt <= LONGEST_POSITION_AGE_MILLISECONDS);
    const busesByIdentifier: Map<string, BusPosition> = new Map(buses.map((bus: BusPosition) => [bus.identifier, bus]));

    const nextNotices: BusNotice[] = pendingIncidents.flatMap((incident: TrackedEvent) => {
      const point: LatitudeLongitude = pointOfIncident(incident);
      const routes: TransportRoutePath[] = routesByPoint.get(point.join()) ?? [];
      // No route is shorter than the straight line, so the buses beyond it need not be followed along theirs.
      const nearbyBuses: BusPosition[] = buses.filter((bus: BusPosition) => distanceMeters(bus.coordinates, point) <= FARTHEST_NOTICE_METERS);
      if (!routes.length || !nearbyBuses.length) return [];
      const approaches: Map<string, BusApproach> = findApproachingBuses(nearbyBuses, cityBuses, routes, point);
      const reportIdentifiers: string[] = incidentIdentifiersOf(incident, incident.identifier);
      const buildNotice = (bus: BusPosition, distanceLeft: number, createdAt: number): BusNotice => ({
        keys: reportIdentifiers.map((identifier: string) => recentKeys.busNotice(identifier, bus.identifier)),
        incident,
        busIdentifier: bus.identifier,
        busLabel: String(bus.busNumber),
        route: describeRoute(bus),
        distance: formatDistance(distanceLeft),
        createdAt,
      });

      const current: BusNotice | undefined = noticesReference.current.find((notice: BusNotice) => reportIdentifiers.includes(notice.incident.identifier));
      const currentBus: BusPosition | undefined = current && busesByIdentifier.get(current.busIdentifier);
      const currentApproach: BusApproach | undefined = current && approaches.get(current.busIdentifier);
      if (current && currentBus && currentApproach && currentApproach.distanceLeft <= FARTHEST_NOTICE_METERS) return [buildNotice(currentBus, currentApproach.distanceLeft, current.createdAt)];

      // A bus that stands still may be waiting at the end of its line; one at a red light is found on the next check.
      const [nearest] = [...approaches]
        .flatMap(([identifier, { distanceLeft }]) => {
          const bus: BusPosition | undefined = busesByIdentifier.get(identifier);
          return bus?.speed && distanceLeft >= NEAREST_NOTICE_METERS && distanceLeft <= FARTHEST_NOTICE_METERS ? [{ bus, distanceLeft }] : [];
        })
        .sort((first, second) => first.distanceLeft - second.distanceLeft);
      return nearest ? [buildNotice(nearest.bus, nearest.distanceLeft, now)] : [];
    });

    const announcedAt: Map<string, number> = announcedAtReference.current;
    const toAnnounce: BusNotice[] = nextNotices.filter((notice: BusNotice) => {
      if (notice.createdAt !== now) return false;
      const reportIdentifiers: string[] = incidentIdentifiersOf(notice.incident, notice.incident.identifier);
      const isRecent: boolean = reportIdentifiers.some((identifier: string) => now - (announcedAt.get(identifier) ?? 0) < ANNOUNCEMENT_GAP_MILLISECONDS);
      if (!isRecent) reportIdentifiers.forEach((identifier: string) => announcedAt.set(identifier, now));
      recordDiagnostic(`aviso de bus: ${notice.busIdentifier} a ${notice.distance} de un incidente sin ver${isRecent ? ", sin anunciar" : ""}`);
      return !isRecent;
    });
    noticesReference.current = nextNotices;
    setNotices((previous: BusNotice[]) => (previous.length || nextNotices.length ? nextNotices : previous));
    if (toAnnounce.length) onAnnounce(toAnnounce);
  }, [isOn, busPositions, cityBuses, pendingIncidents, routesByPoint, onAnnounce]);

  // An incident that was just marked loses its notice at once, without waiting for the next check.
  return useMemo(() => {
    const pendingIdentifiers: Set<string> = new Set(pendingIncidents.flatMap((incident: TrackedEvent) => incidentIdentifiersOf(incident, incident.identifier)));
    const pendingNotices: BusNotice[] = notices.filter((notice: BusNotice) => pendingIdentifiers.has(notice.incident.identifier));
    return pendingNotices.length === notices.length ? notices : pendingNotices;
  }, [notices, pendingIncidents]);
}
