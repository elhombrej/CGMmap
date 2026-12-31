// Notices of camera buses on their way to an incident, or to a controller that is down, that nobody has marked yet, early enough to open the camera
// before the bus gets there. src/App.tsx passes the buses found by src/busCameras/useIncidentApproaches.ts and the
// pending Waze incidents, announces the new notices, and hands the list to "Recientes" in
// src/components/AlertsDrawer.tsx.
//
// Each incident has one notice at a time, about its nearest bus. It stays until that bus gets there, turns away or
// somebody marks the incident; then the next bus may bring another.

import { useEffect, useMemo, useRef, useState } from "react";
import type { TrackedEvent } from "../../shared/types";
import { recordDiagnostic } from "../diagnosticLog";
import { recentKeys } from "../hooks/useClearedRecents";
import { incidentIdentifiersOf } from "../waze/eventGroups";
import { isDownController } from "./downControllers";
import { describeRoute, formatDistance } from "./useBusCameras";
import type { ApproachingCameraBus, IncidentApproaches } from "./useIncidentApproaches";

// A bus is announced from FARTHEST_APPROACH_METERS (src/busCameras/useIncidentApproaches.ts), about six minutes at city
// speed, down to this. Its position is up to a minute old, so a nearer one may arrive before anyone opens the camera:
// this is about two minutes.
const NEAREST_NOTICE_METERS: number = 500;
// On a busy avenue one bus follows another: the list is updated with each, but the sound and the pop-up wait this long.
const ANNOUNCEMENT_GAP_MILLISECONDS: number = 10 * 60000;
// Many controllers can be down at once, some of them for days.
const CONTROLLER_ANNOUNCEMENT_GAP_MILLISECONDS: number = 30 * 60000;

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
  approaches: IncidentApproaches;
  // The incidents and controllers that nobody has marked.
  pendingIncidents: TrackedEvent[];
  // Receives the notices that deserve a pop-up and a sound. Must be stable.
  onAnnounce: (notices: BusNotice[]) => void;
}

const NO_NOTICES: BusNotice[] = [];

export function useBusNotices({ isOn, approaches, pendingIncidents, onAnnounce }: BusNoticesOptions): BusNotice[] {
  const [notices, setNotices] = useState<BusNotice[]>(NO_NOTICES);
  const noticesReference = useRef<BusNotice[]>(NO_NOTICES);
  const pendingIncidentsReference = useRef<TrackedEvent[]>(pendingIncidents);
  pendingIncidentsReference.current = pendingIncidents;
  // When each report was last announced.
  const announcedAtReference = useRef<Map<string, number>>(new Map());
  // Once for every check of the buses.
  useEffect(() => {
    if (!isOn || !approaches.checkedAt) {
      noticesReference.current = NO_NOTICES;
      setNotices(NO_NOTICES);
      return;
    }
    const now: number = approaches.checkedAt;
    const nextNotices: BusNotice[] = pendingIncidentsReference.current.flatMap((incident: TrackedEvent) => {
      const approachingBuses: ApproachingCameraBus[] = approaches.busesByIncident.get(incident.identifier) ?? [];
      const reportIdentifiers: string[] = incidentIdentifiersOf(incident, incident.identifier);
      const buildNotice = ({ bus, distanceLeft }: ApproachingCameraBus, createdAt: number): BusNotice => ({
        keys: reportIdentifiers.map((identifier: string) => recentKeys.busNotice(identifier, bus.identifier)),
        incident,
        busIdentifier: bus.identifier,
        busLabel: String(bus.busNumber),
        route: describeRoute(bus),
        distance: formatDistance(distanceLeft),
        createdAt,
      });

      const current: BusNotice | undefined = noticesReference.current.find((notice: BusNotice) => reportIdentifiers.includes(notice.incident.identifier));
      const currentBus: ApproachingCameraBus | undefined = current && approachingBuses.find(({ bus }: ApproachingCameraBus) => bus.identifier === current.busIdentifier);
      if (current && currentBus) return [buildNotice(currentBus, current.createdAt)];

      // A bus that stands still may be waiting at the end of its line; one at a red light is found on the next check.
      const nearest: ApproachingCameraBus | undefined = approachingBuses.find(({ bus, distanceLeft }: ApproachingCameraBus) => bus.speed && distanceLeft >= NEAREST_NOTICE_METERS);
      return nearest ? [buildNotice(nearest, now)] : [];
    });

    const announcedAt: Map<string, number> = announcedAtReference.current;
    const toAnnounce: BusNotice[] = nextNotices.filter((notice: BusNotice) => {
      if (notice.createdAt !== now) return false;
      const reportIdentifiers: string[] = incidentIdentifiersOf(notice.incident, notice.incident.identifier);
      const announcementGap: number = isDownController(notice.incident.identifier) ? CONTROLLER_ANNOUNCEMENT_GAP_MILLISECONDS : ANNOUNCEMENT_GAP_MILLISECONDS;
      const isRecent: boolean = reportIdentifiers.some((identifier: string) => now - (announcedAt.get(identifier) ?? 0) < announcementGap);
      if (!isRecent) reportIdentifiers.forEach((identifier: string) => announcedAt.set(identifier, now));
      recordDiagnostic(`aviso de bus: ${notice.busIdentifier} a ${notice.distance} de ${isDownController(notice.incident.identifier) ? "un controlador sin marcar" : "un incidente sin ver"}${isRecent ? ", sin anunciar" : ""}`);
      return !isRecent;
    });
    noticesReference.current = nextNotices;
    setNotices((previous: BusNotice[]) => (previous.length || nextNotices.length ? nextNotices : previous));
    if (toAnnounce.length) onAnnounce(toAnnounce);
  }, [isOn, approaches, onAnnounce]);

  // An incident that was just marked loses its notice at once, without waiting for the next check.
  return useMemo(() => {
    const pendingIdentifiers: Set<string> = new Set(pendingIncidents.flatMap((incident: TrackedEvent) => incidentIdentifiersOf(incident, incident.identifier)));
    const pendingNotices: BusNotice[] = notices.filter((notice: BusNotice) => pendingIdentifiers.has(notice.incident.identifier));
    return pendingNotices.length === notices.length ? notices : pendingNotices;
  }, [notices, pendingIncidents]);
}
