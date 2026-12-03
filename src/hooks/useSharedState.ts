// Keeps the browser in step with the shared state by polling the backend (Apps Script in production,
// server/index.ts locally; see src/api.ts). GitHub Pages and Apps Script cannot hold a WebSocket open,
// so this hook polls instead:
//   - every 5 s:  ?src=state -> tracked accidents / stopped vehicles with reviews, and who is online,
//   - every 60 s: ?src=waze  -> the raw Waze feed, parsed here with shared/wazeParser.ts.
// Polling pauses while the tab is hidden and catches up as soon as it is visible again.
//
// Reviews are optimistic: a click shows on this screen at once and is kept on top of every incoming
// list ("pending reviews") until the backend's list contains it, so a poll that left before the click
// cannot flip the pin back while Apps Script is still saving.
//
// src/App.tsx calls this hook once; the map, the alerts drawer and the popups read from it, and the
// "Visto" / "No ubicable" popup buttons call `sendReview`.

import { useCallback, useEffect, useRef, useState } from "react";
import type { EventReview, ReviewRequest, ReviewResponse, ReviewStatus, SharedStateResponse, TrackedEvent, WazeSnapshot } from "../../shared/types";
import { parseWazeFeed } from "../../shared/wazeParser";
import { fetchApiText, postApiJson } from "../api";

export type ConnectionState = "connecting" | "online" | "offline";

export interface ServerError {
  message: string;
  count: number;
}

export interface SharedState {
  connectionState: ConnectionState;
  wazeSnapshot: WazeSnapshot | null;
  trackedEvents: TrackedEvent[];
  onlineUserNames: string[];
  // A new object for every error (count increases), so App shows a toast even when the message repeats.
  lastServerError: ServerError | null;
  sendReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
}

const STATE_POLL_MILLISECONDS: number = 5000;
const WAZE_POLL_MILLISECONDS: number = 60000;
const NEW_EVENT_WINDOW_MILLISECONDS: number = 3 * 60000;
// A click that the backend never confirms (lost request) stops overriding the shared list after this long.
const PENDING_REVIEW_LIFETIME_MILLISECONDS: number = 30000;

// A review clicked here that the backend has not echoed back yet. `review` is null for "undo".
interface PendingReview {
  review: EventReview | null;
  clickedAt: number;
}

// True when the backend already holds the same decision as the local click.
function isSameReview(serverReview: EventReview | null | undefined, localReview: EventReview | null): boolean {
  if (!serverReview || !localReview) return !serverReview && !localReview;
  return serverReview.status === localReview.status && serverReview.reviewerName === localReview.reviewerName;
}

// `onNewEvents` receives events that appeared since the previous poll, so App can show toasts and play a sound.
export function useSharedState(userName: string, onNewEvents: (events: TrackedEvent[]) => void): SharedState {
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [wazeSnapshot, setWazeSnapshot] = useState<WazeSnapshot | null>(null);
  const [trackedEvents, setTrackedEvents] = useState<TrackedEvent[]>([]);
  const [onlineUserNames, setOnlineUserNames] = useState<string[]>([]);
  // The message plus a counter, so the same error twice still shows a second toast.
  const [serverError, setServerError] = useState<ServerError | null>(null);
  const userNameReference = useRef<string>(userName);
  userNameReference.current = userName;
  const newEventsCallbackReference = useRef(onNewEvents);
  newEventsCallbackReference.current = onNewEvents;
  // Identifiers already shown once; null until the first successful poll, which only seeds it (no alarms on open).
  const knownIdentifiersReference = useRef<Set<string> | null>(null);

  const reportError = useCallback((message: string): void => {
    setServerError((previous) => ({ message, count: (previous?.count ?? 0) + 1 }));
  }, []);

  // Clicks waiting for the backend, by event identifier. See PendingReview.
  const pendingReviewsReference = useRef<Map<string, PendingReview>>(new Map());

  // Lays the pending clicks over a list from the backend, and forgets clicks the backend now confirms
  // (or that are too old to still be in flight).
  const overlayPendingReviews = useCallback((events: TrackedEvent[]): TrackedEvent[] => {
    const pendingReviews: Map<string, PendingReview> = pendingReviewsReference.current;
    if (pendingReviews.size === 0) return events;
    const now: number = Date.now();
    return events.map((trackedEvent: TrackedEvent) => {
      const pending: PendingReview | undefined = pendingReviews.get(trackedEvent.identifier);
      if (!pending) return trackedEvent;
      if (isSameReview(trackedEvent.review, pending.review) || now - pending.clickedAt > PENDING_REVIEW_LIFETIME_MILLISECONDS) {
        pendingReviews.delete(trackedEvent.identifier);
        return trackedEvent;
      }
      return { ...trackedEvent, review: pending.review };
    });
  }, []);

  // Applies a fresh event list and tells App about events it has not seen before. Only events the backend
  // first saw in the last few minutes count as new, so a backend that is still warming up (or a page that
  // missed polls while asleep) does not raise alarms for old events.
  const applyEvents = useCallback((events: TrackedEvent[], serverTime: number = Date.now()): void => {
    setTrackedEvents(overlayPendingReviews(events));
    const knownIdentifiers: Set<string> | null = knownIdentifiersReference.current;
    if (knownIdentifiers) {
      const newEvents: TrackedEvent[] = events.filter(
        (trackedEvent: TrackedEvent) =>
          trackedEvent.isActive && !knownIdentifiers.has(trackedEvent.identifier) && serverTime - trackedEvent.firstSeenAt < NEW_EVENT_WINDOW_MILLISECONDS,
      );
      if (newEvents.length) newEventsCallbackReference.current(newEvents);
    }
    knownIdentifiersReference.current = new Set(events.map((trackedEvent: TrackedEvent) => trackedEvent.identifier));
  }, [overlayPendingReviews]);

  const pollState = useCallback(async (): Promise<void> => {
    try {
      const response: SharedStateResponse = JSON.parse(await fetchApiText("state", { user: userNameReference.current }));
      if (response.error) throw new Error(response.error);
      applyEvents(response.events ?? [], response.serverTime);
      setOnlineUserNames(response.onlineUserNames ?? []);
      setConnectionState("online");
    } catch (error) {
      setConnectionState("offline");
      console.warn("[shared state] poll failed:", error);
    }
  }, [applyEvents]);

  const pollWaze = useCallback(async (): Promise<void> => {
    try {
      const snapshot: WazeSnapshot = parseWazeFeed(JSON.parse(await fetchApiText("waze")), Date.now());
      setWazeSnapshot(snapshot);
    } catch (error) {
      // Keep the last good alerts on screen and only report the problem.
      const errorMessage: string = error instanceof Error ? error.message : String(error);
      setWazeSnapshot((previous) => (previous ? { ...previous, errorMessage } : { fetchedAt: Date.now(), alerts: [], lines: [], errorMessage }));
    }
  }, []);

  // Both polls run on their own timers, skip while the tab is hidden, and run at once when it becomes visible.
  useEffect(() => {
    void pollState();
    void pollWaze();
    const stateTimer: number = window.setInterval(() => !document.hidden && void pollState(), STATE_POLL_MILLISECONDS);
    const wazeTimer: number = window.setInterval(() => !document.hidden && void pollWaze(), WAZE_POLL_MILLISECONDS);
    const handleVisibilityChange = (): void => {
      if (document.hidden) return;
      void pollState();
      void pollWaze();
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      window.clearInterval(stateTimer);
      window.clearInterval(wazeTimer);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [pollState, pollWaze]);

  // A name change is announced right away so the online list updates without waiting for the next poll.
  useEffect(() => {
    if (userName) void pollState();
  }, [userName, pollState]);

  // Shows the review immediately (optimistic update) and keeps it on screen until the backend confirms it.
  // If the backend refuses, the click is dropped, the next poll restores the true state and the user sees why.
  // The local update waits one tick: the clicked popup button is replaced by this update, and if that
  // happened while the click was still bubbling, Leaflet would see a click on the map and close the popup.
  const sendReview = useCallback((eventIdentifier: string, status: ReviewStatus | null): void => {
    const reviewerName: string = userNameReference.current;
    const review: EventReview | null = status ? { status, reviewerName, reviewedAt: Date.now() } : null;
    pendingReviewsReference.current.set(eventIdentifier, { review, clickedAt: Date.now() });
    window.setTimeout(() => {
      setTrackedEvents((previous: TrackedEvent[]) =>
        previous.map((trackedEvent: TrackedEvent) => (trackedEvent.identifier === eventIdentifier ? { ...trackedEvent, review } : trackedEvent)),
      );
    }, 0);
    const forgetClickAndResync = (message: string): void => {
      pendingReviewsReference.current.delete(eventIdentifier);
      reportError(message);
      void pollState();
    };
    const request: ReviewRequest = { action: "review", eventIdentifier, status, userName: reviewerName };
    postApiJson<ReviewResponse>(request)
      .then((response: ReviewResponse) => {
        if (response.error) forgetClickAndResync(response.error);
        else if (response.events) applyEvents(response.events, response.serverTime);
      })
      .catch((error: unknown) => forgetClickAndResync("No se pudo guardar: " + (error instanceof Error ? error.message : String(error))));
  }, [applyEvents, pollState, reportError]);

  return {
    connectionState,
    wazeSnapshot,
    trackedEvents,
    onlineUserNames,
    lastServerError: serverError,
    sendReview,
  };
}
