// Keeps the shared list of accidents and stopped vehicles, with each one's review, in the
// SharedCache for 24 hours after it was last seen. This list is both the "Activos" tab
// (isActive = true) and the shared "Historial" that every user sees.
//
// server/index.ts calls `applyWazeSnapshot` after each Waze poll and `setReview` when a client
// clicks "Visto" or "No ubicable"; both return data that server/index.ts broadcasts to clients.

import type { LatitudeLongitude, EventReview, EventViewer, PriorityEventKind, ReviewStatus, TrackedEvent, WazeAlertFeature, WazeSnapshot } from "../shared/types.js";
import type { SharedCache } from "./sharedCache.js";
import { distanceMeters } from "../src/map/geometry.js";

export const EVENT_KEY_PREFIX: string = "event:";

// Long enough to cover a whole work shift with margin.
export const EVENT_RETENTION_MILLISECONDS: number = 24 * 60 * 60 * 1000;

// Result of one poll: the full list to broadcast, plus the identifiers that are new since last time.
export interface TrackerUpdate {
  events: TrackedEvent[];
  newEventIdentifiers: string[];
}

export class EventTracker {
  constructor(private readonly cache: SharedCache) {}

  // Every tracked event that is still inside the retention window, newest first.
  listEvents(): TrackedEvent[] {
    return this.cache
      .valuesWithPrefix<TrackedEvent>(EVENT_KEY_PREFIX)
      .sort((first: TrackedEvent, second: TrackedEvent) => second.firstSeenAt - first.firstSeenAt);
  }

  // Compares the latest feed with the cache: adds new events, refreshes the ones still present
  // and marks the ones that vanished from the feed as ended. The very first poll on an empty cache
  // only seeds the list, so a fresh server start does not fire alarms for old events.
  applyWazeSnapshot(snapshot: WazeSnapshot): TrackerUpdate {
    const now: number = Date.now();
    const existingEvents: Map<string, TrackedEvent> = new Map(
      this.listEvents().map((trackedEvent: TrackedEvent) => [trackedEvent.identifier, trackedEvent]),
    );
    const isSeedingRun: boolean = existingEvents.size === 0;
    const currentIdentifiers: Set<string> = new Set();
    const newEventIdentifiers: string[] = [];

    snapshot.alerts
      .filter((alert: WazeAlertFeature) => alert.priorityKind !== null)
      .forEach((alert: WazeAlertFeature) => {
        currentIdentifiers.add(alert.identifier);
        const previous: TrackedEvent | undefined = existingEvents.get(alert.identifier);
        const trackedEvent: TrackedEvent = {
          identifier: alert.identifier,
          kind: alert.priorityKind!,
          label: alert.label,
          iconName: alert.iconName,
          color: alert.color,
          street: alert.street,
          city: alert.city,
          description: alert.description,
          coordinates: alert.coordinates,
          heading: alert.heading,
          publishedAt: alert.publishedAt,
          firstSeenAt: previous?.firstSeenAt ?? now,
          lastSeenAt: now,
          isActive: true,
          endedAt: null,
          review: previous?.review ?? null,
          viewers: previous?.viewers ?? [],
          comments: previous?.comments ?? [],
          validatedCoordinates: previous?.validatedCoordinates ?? null,
          validatedBy: previous?.validatedBy,
          validatedAt: previous?.validatedAt,
          solvedAt: previous?.solvedAt,
          solvedBy: previous?.solvedBy,
          postedAt: previous?.postedAt,
          postedBy: previous?.postedBy,
          correctedKind: previous?.correctedKind,
          correctedBy: previous?.correctedBy,
          correctedAt: previous?.correctedAt,
          correctedOrigin: previous?.correctedOrigin,
        };
        if (!previous) Object.assign(trackedEvent, this.inheritedKind(trackedEvent));
        if (!previous && !isSeedingRun) newEventIdentifiers.push(alert.identifier);
        this.store(trackedEvent);
      });

    existingEvents.forEach((trackedEvent: TrackedEvent) => {
      if (trackedEvent.isActive && !currentIdentifiers.has(trackedEvent.identifier)) {
        // Keep the original lastSeenAt so the 24-hour window still counts from the last sighting.
        this.store({ ...trackedEvent, isActive: false, endedAt: now }, trackedEvent.lastSeenAt);
      }
    });

    return { events: this.listEvents(), newEventIdentifiers };
  }

  // Records (or clears, when status is null) a review. Returns the updated list, or null when the
  // event is unknown, for example because it already left the 24-hour window.
  setReview(eventIdentifier: string, status: ReviewStatus | null, reviewerName: string): TrackedEvent[] | null {
    const trackedEvent: TrackedEvent | undefined = this.cache.get<TrackedEvent>(EVENT_KEY_PREFIX + eventIdentifier);
    if (!trackedEvent) return null;
    const review: EventReview | null = status ? { status, reviewerName, reviewedAt: Date.now() } : null;
    this.store({ ...trackedEvent, review }, trackedEvent.lastSeenAt);
    return this.listEvents();
  }

  // Records that `userName` opened the event's popup (once per name), mirroring the "view" action in Code.gs.
  addViewer(eventIdentifier: string, userName: string): TrackedEvent[] | null {
    const trackedEvent: TrackedEvent | undefined = this.cache.get<TrackedEvent>(EVENT_KEY_PREFIX + eventIdentifier);
    if (!trackedEvent) return null;
    const viewers: EventViewer[] = trackedEvent.viewers ?? [];
    if (!viewers.some((viewer: EventViewer) => viewer.userName === userName)) {
      this.store({ ...trackedEvent, viewers: [...viewers, { userName, viewedAt: Date.now() }] }, trackedEvent.lastSeenAt);
    }
    return this.listEvents();
  }

  addComment(eventIdentifier: string, userName: string, text: string): TrackedEvent[] | null {
    const trackedEvent: TrackedEvent | undefined = this.cache.get<TrackedEvent>(EVENT_KEY_PREFIX + eventIdentifier);
    if (!trackedEvent) return null;
    this.store({ ...trackedEvent, comments: [...(trackedEvent.comments ?? []), { userName, text, createdAt: Date.now() }].slice(-15) }, trackedEvent.lastSeenAt);
    return this.listEvents();
  }

  // Saves the corrected point of an event (or clears it with null). Returns the updated list, or null when unknown.
  setValidatedLocation(eventIdentifier: string, coordinates: LatitudeLongitude | null, userName: string): TrackedEvent[] | null {
    const trackedEvent: TrackedEvent | undefined = this.cache.get<TrackedEvent>(EVENT_KEY_PREFIX + eventIdentifier);
    if (!trackedEvent) return null;
    this.store({ ...trackedEvent, validatedCoordinates: coordinates, validatedBy: coordinates ? userName : undefined, validatedAt: coordinates ? Date.now() : undefined }, trackedEvent.lastSeenAt);
    return this.listEvents();
  }

  // "Retirado" on every report of an incident, or taken back.
  setSolved(eventIdentifiers: string[], isSolved: boolean, userName: string): TrackedEvent[] | null {
    const targets: TrackedEvent[] = this.listEvents().filter((trackedEvent: TrackedEvent) => eventIdentifiers.includes(trackedEvent.identifier));
    targets.forEach((target: TrackedEvent) => this.store({ ...target, solvedAt: isSolved ? Date.now() : undefined, solvedBy: isSolved ? userName : undefined }));
    return targets.length ? this.listEvents() : null;
  }

  // "Publicado" in X on every report of an incident (savePostedEvents in SharedEvents.gs).
  setPosted(eventIdentifiers: string[], userName: string): TrackedEvent[] | null {
    const targets: TrackedEvent[] = this.listEvents().filter((trackedEvent: TrackedEvent) => eventIdentifiers.includes(trackedEvent.identifier));
    targets.forEach((target: TrackedEvent) => this.store({ ...target, postedAt: Date.now(), postedBy: userName }));
    return targets.length ? this.listEvents() : null;
  }

  // "Cambiar a…" on every report of an incident (saveChangedKind in SharedEvents.gs).
  setKind(eventIdentifiers: string[], kind: PriorityEventKind, userName: string): TrackedEvent[] | null {
    const targets: TrackedEvent[] = this.listEvents().filter((trackedEvent: TrackedEvent) => eventIdentifiers.includes(trackedEvent.identifier));
    targets.forEach((target: TrackedEvent) => this.store({ ...target, correctedKind: kind, correctedBy: userName, correctedAt: Date.now(), correctedOrigin: target.validatedCoordinates ?? target.coordinates }));
    return targets.length ? this.listEvents() : null;
  }

  // The kind an operator gave to the incident that this new report repeats, if any (inheritedKind in SharedEvents.gs).
  private inheritedKind(report: TrackedEvent): Partial<TrackedEvent> {
    const source: TrackedEvent | undefined = this.listEvents()
      .filter((item: TrackedEvent) => item.correctedKind && item.correctedKind !== item.kind && item.kind === report.kind && !item.solvedAt && report.firstSeenAt - item.lastSeenAt <= 10 * 60000 && distanceMeters(item.correctedOrigin ?? item.coordinates, report.coordinates) <= 1000)
      .filter((item: TrackedEvent) => {
        const meters: number = distanceMeters(item.validatedCoordinates ?? item.coordinates, report.coordinates);
        return meters <= 200 || (meters <= 500 && (!item.street || !report.street || item.street === report.street));
      })
      .sort((first: TrackedEvent, second: TrackedEvent) => (second.correctedAt ?? 0) - (first.correctedAt ?? 0))[0];
    return source ? { correctedKind: source.correctedKind, correctedBy: source.correctedBy, correctedAt: source.correctedAt, correctedOrigin: source.correctedOrigin } : {};
  }

  // Writes one event; it expires 24 hours after `lastSeenAt` (default: the event's own lastSeenAt).
  private store(trackedEvent: TrackedEvent, lastSeenAt: number = trackedEvent.lastSeenAt): void {
    const timeToLive: number = Math.max(1000, lastSeenAt + EVENT_RETENTION_MILLISECONDS - Date.now());
    this.cache.set(EVENT_KEY_PREFIX + trackedEvent.identifier, trackedEvent, timeToLive);
  }
}
