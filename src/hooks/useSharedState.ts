// Keeps the browser in step with the shared state by polling the backend (Apps Script in production,
// server/index.ts locally; see src/api.ts). GitHub Pages and Apps Script cannot hold a WebSocket open,
// so this hook polls instead:
//   - every 5 s:  ?src=state -> tracked accidents / stopped vehicles with reviews, and who is online,
//   - every 60 s: ?src=waze  -> the raw Waze feed, parsed here with shared/wazeParser.ts.
// Polling pauses while the tab is hidden and catches up as soon as it is visible again. While the incidents are being
// recorded (src/busCameras/useIncidentRecordings.ts) it goes on, once a minute.
//
// Reviews are optimistic: a click shows on this screen at once and is kept on top of every incoming
// list ("pending reviews") until the backend's list contains it, so a poll that left before the click
// cannot flip the pin back while Apps Script is still saving.
//
// Opening an event's popup is shared too: `sendView` adds this user to the event's `viewers` (light blue
// ring on the map, "Abierto por" in the popup). It is optimistic in the same way ("pending views"), and a
// failure is silent because it is only informative.
//
// The marks of the Omnia controllers (On / Off / opened) travel in the same `state` answer. `sendControllerMark` is
// optimistic like the reviews (src/controllers/controllerMarks.ts); the backend keeps these marks without expiry, until
// `resetControllerMarks` says that their failure is over (src/controllers/useOutdatedControllerMarks.ts).
//
// src/App.tsx calls this hook once; the map, the alerts drawer and the popups read from it, the
// "Visto" / "No ubicable" popup buttons call `sendReview`, and App calls `sendView` when a popup opens.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ControllerMark, ControllerMarkHistory, ControllerMarkRequest, ControllerMarkResetRequest, ControllerMarkResponse, ControllerMarks, ControllerMarkState, LatitudeLongitude, EventReview, EventViewer, OutdatedControllerMark, PriorityEventKind, ReviewRequest, ChangeKindRequest, CommentRequest, PostedRequest, RelocateRequest, SolveRequest, ViewRequest, ReviewResponse, ReviewStatus, SharedStateResponse, TrackedEvent, WazeSnapshot } from "../../shared/types";
import { parseWazeFeed } from "../../shared/wazeParser";
import { fetchApiText, postApiJson } from "../api";
import { startBackgroundTimer } from "../backgroundTimer";
import { readCached, writeCached } from "../browserCache";
import { overlayPendingControllerMarks, type PendingControllerMark } from "../controllers/controllerMarks";
import { withCorrectedKind } from "../waze/incidentKind";

export type ConnectionState = "connecting" | "online" | "offline";

export interface ServerError {
  message: string;
  count: number;
}

export interface SharedState {
  connectionState: ConnectionState;
  wazeSnapshot: WazeSnapshot | null;
  trackedEvents: TrackedEvent[];
  // Operators' marks on the Omnia controllers, by controller id.
  controllerMarks: ControllerMarks;
  // Today's marks of failures that are over, only as information.
  controllerMarkHistory: ControllerMarkHistory;
  onlineUserNames: string[];
  // A new object for every error (count increases), so App shows a toast even when the message repeats.
  lastServerError: ServerError | null;
  sendReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
  sendComment: (eventIdentifier: string, text: string) => Promise<boolean>;
  // Saves the corrected point of an incident (null goes back to Waze's point). Resolves to false when not saved.
  sendRelocation: (eventIdentifier: string, coordinates: LatitudeLongitude | null) => Promise<boolean>;
  // "Retirado" on every report of an incident, or taken back. Resolves to false when not saved.
  sendSolved: (eventIdentifiers: string[], isSolved: boolean) => Promise<boolean>;
  // Makes every report of an incident an accident or a stopped vehicle, whatever Waze says. Resolves to false when not saved.
  sendKind: (eventIdentifiers: string[], kind: PriorityEventKind) => Promise<boolean>;
  // Marks every report of an incident as published on X. Resolves to false when not saved.
  sendPosted: (eventIdentifiers: string[]) => Promise<boolean>;
  sendView: (eventIdentifier: string) => void;
  // Marks a controller On or Off, records that it was opened ("viewed"), or removes its mark (null). `status` is what
  // Omnia reports for it now.
  sendControllerMark: (controllerIdentifier: string, state: ControllerMarkState | null, status: string | undefined) => void;
  // Takes marks off for everyone because their failure is over.
  resetControllerMarks: (outdatedMarks: OutdatedControllerMark[]) => void;
  // Asks for the Waze feed now (confirmations change quickly); skipped when one was asked for in the last 20 s.
  refreshWaze: () => void;
}

const STATE_POLL_MILLISECONDS: number = 5000;
const WAZE_POLL_MILLISECONDS: number = 60000;
const HIDDEN_POLL_MILLISECONDS: number = 60000;
// A poll that has not answered by then is dropped; the next one starts on schedule.
const POLL_TIMEOUT_MILLISECONDS: number = 25000;
// A saved Waze snapshot or event list older than this is not shown: old incidents must never look current.
const RECENT_COPY_MILLISECONDS: number = 10 * 60000;
const NEW_EVENT_WINDOW_MILLISECONDS: number = 3 * 60000;
// A click that the backend never confirms (lost request) stops overriding the shared list after this long.
const PENDING_REVIEW_LIFETIME_MILLISECONDS: number = 30000;

// A review clicked here that the backend has not echoed back yet. `review` is null for "undo".
interface PendingReview {
  review: EventReview | null;
  clickedAt: number;
}

// This user's "opened" notice that the backend has not echoed back yet.
interface PendingView {
  viewer: EventViewer;
  openedAt: number;
}

// True when the backend already holds the same decision as the local click.
function isSameReview(serverReview: EventReview | null | undefined, localReview: EventReview | null): boolean {
  if (!serverReview || !localReview) return !serverReview && !localReview;
  return serverReview.status === localReview.status && serverReview.reviewerName === localReview.reviewerName;
}

// An event that an operator marked as gone is over for the whole page, although Waze still lists it.
function endSolved(trackedEvent: TrackedEvent): TrackedEvent {
  return trackedEvent.solvedAt ? { ...trackedEvent, isActive: false, endedAt: Math.min(trackedEvent.solvedAt, trackedEvent.endedAt ?? Infinity) } : trackedEvent;
}

// `onNewEvents` receives the events that appeared since the previous poll, so App can show toasts and play a sound,
// and the rest of the list, ended ones included, so App can tell which are one more report of a known incident.
export function useSharedState(userName: string, onNewEvents: (newEvents: TrackedEvent[], otherEvents: TrackedEvent[]) => void, pollsWhileHidden: boolean): SharedState {
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  // Copies from the last minutes (see src/browserCache.ts) fill the map at once; the first polls replace them.
  const [wazeSnapshot, setWazeSnapshot] = useState<WazeSnapshot | null>(() => readCached<WazeSnapshot>("waze", RECENT_COPY_MILLISECONDS)?.value ?? null);
  const [trackedEvents, setTrackedEvents] = useState<TrackedEvent[]>(() => readCached<TrackedEvent[]>("events", RECENT_COPY_MILLISECONDS)?.value ?? []);
  const lastSavedEventsReference = useRef<string>("");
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

  // "Opened" notices waiting for the backend, by event identifier. See PendingView.
  const pendingViewsReference = useRef<Map<string, PendingView>>(new Map());

  // Lays the pending clicks and "opened" notices over a list from the backend, and forgets the ones the
  // backend now confirms (or that are too old to still be in flight).
  const overlayPendingReviews = useCallback((events: TrackedEvent[]): TrackedEvent[] => {
    const pendingReviews: Map<string, PendingReview> = pendingReviewsReference.current;
    const pendingViews: Map<string, PendingView> = pendingViewsReference.current;
    if (pendingReviews.size === 0 && pendingViews.size === 0) return events;
    const now: number = Date.now();
    return events.map((trackedEvent: TrackedEvent) => {
      let result: TrackedEvent = trackedEvent;
      const pending: PendingReview | undefined = pendingReviews.get(trackedEvent.identifier);
      if (pending) {
        if (isSameReview(trackedEvent.review, pending.review) || now - pending.clickedAt > PENDING_REVIEW_LIFETIME_MILLISECONDS) {
          pendingReviews.delete(trackedEvent.identifier);
        } else {
          result = { ...result, review: pending.review };
        }
      }
      const pendingView: PendingView | undefined = pendingViews.get(trackedEvent.identifier);
      if (pendingView) {
        const viewers: EventViewer[] = trackedEvent.viewers ?? [];
        const isConfirmed: boolean = viewers.some((viewer: EventViewer) => viewer.userName === pendingView.viewer.userName);
        if (isConfirmed || now - pendingView.openedAt > PENDING_REVIEW_LIFETIME_MILLISECONDS) {
          pendingViews.delete(trackedEvent.identifier);
        } else {
          result = { ...result, viewers: [...viewers, pendingView.viewer] };
        }
      }
      return result;
    });
  }, []);

  // Applies a fresh event list and tells App about events it has not seen before. Only events the backend
  // first saw in the last few minutes count as new, so a backend that is still warming up (or a page that
  // missed polls while asleep) does not raise alarms for old events.
  const applyEvents = useCallback((serverEvents: TrackedEvent[], serverTime: number = Date.now()): void => {
    const events: TrackedEvent[] = serverEvents.map(withCorrectedKind).map(endSolved);
    // The state is polled every 5 seconds and mostly has not changed. Keeping the same array when the content is
    // identical lets React and the map skip re-rendering the popup and rebuilding every pin on each poll.
    const nextEvents: TrackedEvent[] = overlayPendingReviews(events);
    setTrackedEvents((previous: TrackedEvent[]) => (JSON.stringify(previous) === JSON.stringify(nextEvents) ? previous : nextEvents));
    const nextEventsText: string = JSON.stringify(nextEvents);
    if (nextEventsText !== lastSavedEventsReference.current) {
      lastSavedEventsReference.current = nextEventsText;
      writeCached("events", nextEvents);
    }
    const knownIdentifiers: Set<string> | null = knownIdentifiersReference.current;
    if (knownIdentifiers) {
      const newEvents: TrackedEvent[] = events.filter(
        (trackedEvent: TrackedEvent) =>
          trackedEvent.isActive && !knownIdentifiers.has(trackedEvent.identifier) && serverTime - trackedEvent.firstSeenAt < NEW_EVENT_WINDOW_MILLISECONDS,
      );
      if (newEvents.length) newEventsCallbackReference.current(newEvents, events.filter((trackedEvent: TrackedEvent) => !newEvents.includes(trackedEvent)));
    }
    knownIdentifiersReference.current = new Set(events.map((trackedEvent: TrackedEvent) => trackedEvent.identifier));
  }, [overlayPendingReviews]);

  // The controllers' marks, with the clicks the backend has not confirmed yet laid on top. The same object is kept
  // when nothing changed, so the 5-second polls do not redraw every controller pin.
  const [controllerMarks, setControllerMarks] = useState<ControllerMarks>({});
  const controllerMarksReference = useRef<ControllerMarks>(controllerMarks);
  controllerMarksReference.current = controllerMarks;
  const pendingControllerMarksReference = useRef<Map<string, PendingControllerMark>>(new Map());
  const [controllerMarkHistory, setControllerMarkHistory] = useState<ControllerMarkHistory>({});
  const applyControllerMarks = useCallback((serverMarks: ControllerMarks, serverHistory: ControllerMarkHistory = {}): void => {
    setControllerMarkHistory((previous: ControllerMarkHistory) => (JSON.stringify(previous) === JSON.stringify(serverHistory) ? previous : serverHistory));
    const nextMarks: ControllerMarks = overlayPendingControllerMarks(serverMarks, pendingControllerMarksReference.current, Date.now(), PENDING_REVIEW_LIFETIME_MILLISECONDS);
    setControllerMarks((previous: ControllerMarks) => (JSON.stringify(previous) === JSON.stringify(nextMarks) ? previous : nextMarks));
  }, []);

  // True while a poll is waiting for its answer, so a slow Apps Script never gets a second copy of the
  // same request stacked on top (each waiting run counts against its limit of simultaneous runs).
  const isStatePollRunningReference = useRef<boolean>(false);
  const isWazePollRunningReference = useRef<boolean>(false);
  const lastWazePollStartedAtReference = useRef<number>(0);

  const pollState = useCallback(async (): Promise<void> => {
    if (isStatePollRunningReference.current) return;
    isStatePollRunningReference.current = true;
    try {
      const response: SharedStateResponse = JSON.parse(await fetchApiText("state", { user: userNameReference.current }, POLL_TIMEOUT_MILLISECONDS));
      if (response.error) throw new Error(response.error);
      applyEvents(response.events ?? [], response.serverTime);
      applyControllerMarks(response.controllerMarks ?? {}, response.controllerMarkHistory);
      const nextUserNames: string[] = response.onlineUserNames ?? [];
      setOnlineUserNames((previous: string[]) => (previous.join("\u0001") === nextUserNames.join("\u0001") ? previous : nextUserNames));
      setConnectionState("online");
    } catch (error) {
      setConnectionState("offline");
      console.warn("[shared state] poll failed:", error);
    } finally {
      isStatePollRunningReference.current = false;
    }
  }, [applyEvents, applyControllerMarks]);

  const pollWaze = useCallback(async (): Promise<void> => {
    if (isWazePollRunningReference.current) return;
    isWazePollRunningReference.current = true;
    lastWazePollStartedAtReference.current = Date.now();
    try {
      const snapshot: WazeSnapshot = parseWazeFeed(JSON.parse(await fetchApiText("waze", {}, POLL_TIMEOUT_MILLISECONDS)), Date.now());
      setWazeSnapshot(snapshot);
      writeCached("waze", snapshot);
    } catch (error) {
      // Keep the last good alerts on screen and only report the problem.
      const errorMessage: string = error instanceof Error ? error.message : String(error);
      setWazeSnapshot((previous) => (previous ? { ...previous, errorMessage } : { fetchedAt: Date.now(), alerts: [], lines: [], errorMessage }));
    } finally {
      isWazePollRunningReference.current = false;
    }
  }, []);

  // Opening a Waze report refreshes the feed, so its confirmations ("pulgares") are as new as the backend's
  // copy (which Apps Script keeps for 55 s). Without it they could be up to two minutes old.
  const refreshWaze = useCallback((): void => {
    if (Date.now() - lastWazePollStartedAtReference.current < 20000) return;
    void pollWaze();
  }, [pollWaze]);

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

  useEffect(() => {
    if (!pollsWhileHidden) return;
    let cancelTimer: () => void = () => undefined;
    const poll = (): void => {
      if (document.hidden) {
        void pollState();
        void pollWaze();
      }
      cancelTimer = startBackgroundTimer(poll, HIDDEN_POLL_MILLISECONDS);
    };
    cancelTimer = startBackgroundTimer(poll, HIDDEN_POLL_MILLISECONDS);
    return () => cancelTimer();
  }, [pollsWhileHidden, pollState, pollWaze]);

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

  // Records that this user opened the event's popup. Skipped without a name, and when the name is already
  // listed (or already on its way), so opening the same event again sends nothing. Like `sendReview` the
  // local update waits one tick, and errors are only logged: the ring is informative, not a decision.
  const trackedEventsReference = useRef<TrackedEvent[]>(trackedEvents);
  trackedEventsReference.current = trackedEvents;
  const sendView = useCallback((eventIdentifier: string): void => {
    const viewerName: string = userNameReference.current;
    if (!viewerName || pendingViewsReference.current.has(eventIdentifier)) return;
    const trackedEvent: TrackedEvent | undefined = trackedEventsReference.current.find((item: TrackedEvent) => item.identifier === eventIdentifier);
    if (!trackedEvent || (trackedEvent.viewers ?? []).some((viewer: EventViewer) => viewer.userName === viewerName)) return;
    const viewer: EventViewer = { userName: viewerName, viewedAt: Date.now() };
    pendingViewsReference.current.set(eventIdentifier, { viewer, openedAt: Date.now() });
    window.setTimeout(() => {
      setTrackedEvents((previous: TrackedEvent[]) =>
        previous.map((item: TrackedEvent) =>
          item.identifier === eventIdentifier && !(item.viewers ?? []).some((existing: EventViewer) => existing.userName === viewerName)
            ? { ...item, viewers: [...(item.viewers ?? []), viewer] }
            : item,
        ),
      );
    }, 0);
    // A refused notice (for example an Apps Script that was not republished yet) is dropped, so the next
    // poll shows the true shared state again.
    const forgetView = (reason: unknown): void => {
      pendingViewsReference.current.delete(eventIdentifier);
      console.warn("[shared state] view not saved:", reason);
    };
    const request: ViewRequest = { action: "view", eventIdentifier, userName: viewerName };
    postApiJson<ReviewResponse>(request)
      .then((response: ReviewResponse) => {
        if (response.error) forgetView(response.error);
        else if (response.events) applyEvents(response.events, response.serverTime);
      })
      .catch((error: unknown) => forgetView(error));
  }, [applyEvents]);

  // Shows the controller's mark at once and sends it. Opening a controller ("viewed") is skipped without a name or when
  // it already has a mark, and its errors are only logged; a refused On / Off / removal is dropped and explained.
  // The local update waits one tick for the same reason as in `sendReview`.
  const sendControllerMark = useCallback((controllerIdentifier: string, state: ControllerMarkState | null, status: string | undefined): void => {
    const markerName: string = userNameReference.current;
    const isOpening: boolean = state === "viewed";
    if (isOpening && (!markerName || controllerMarksReference.current[controllerIdentifier] || pendingControllerMarksReference.current.has(controllerIdentifier))) return;
    const mark: ControllerMark | null = state ? { state, userName: markerName, markedAt: Date.now(), status } : null;
    const pendingMark: PendingControllerMark = { mark, clickedAt: Date.now() };
    pendingControllerMarksReference.current.set(controllerIdentifier, pendingMark);
    window.setTimeout(() => {
      setControllerMarks((previous: ControllerMarks) => {
        const nextMarks: ControllerMarks = { ...previous };
        if (mark) nextMarks[controllerIdentifier] = mark;
        else delete nextMarks[controllerIdentifier];
        return nextMarks;
      });
    }, 0);
    const forgetMarkAndResync = (reason: string): void => {
      // A newer click on the same controller stays.
      if (pendingControllerMarksReference.current.get(controllerIdentifier) === pendingMark) pendingControllerMarksReference.current.delete(controllerIdentifier);
      if (isOpening) console.warn("[shared state] controller opening not saved:", reason);
      else reportError(reason);
      void pollState();
    };
    const request: ControllerMarkRequest = { action: "controllerMark", controllerIdentifier, state, status, userName: markerName };
    postApiJson<ControllerMarkResponse>(request)
      .then((response: ControllerMarkResponse) => {
        if (response.error) forgetMarkAndResync(response.error);
        else if (response.controllerMarks) applyControllerMarks(response.controllerMarks, response.controllerMarkHistory);
      })
      .catch((error: unknown) => forgetMarkAndResync("No se pudo guardar la marca: " + (error instanceof Error ? error.message : String(error))));
  }, [applyControllerMarks, pollState, reportError]);

  // Nobody clicked anything, so a failure is only logged: the mark is still there and the next reading of Omnia asks again.
  const resetControllerMarks = useCallback((outdatedMarks: OutdatedControllerMark[]): void => {
    const request: ControllerMarkResetRequest = { action: "controllerMarkReset", marks: outdatedMarks };
    postApiJson<ControllerMarkResponse>(request)
      .then((response: ControllerMarkResponse) => {
        if (response.error) console.warn("[shared state] controller marks not reset:", response.error);
        else if (response.controllerMarks) applyControllerMarks(response.controllerMarks, response.controllerMarkHistory);
      })
      .catch((error: unknown) => console.warn("[shared state] controller marks not reset:", error));
  }, [applyControllerMarks]);

  // Saves a comment; the answer carries the updated list. Resolves to false (after telling why) when not saved.
  const sendComment = useCallback(async (eventIdentifier: string, text: string): Promise<boolean> => {
    const request: CommentRequest = { action: "comment", eventIdentifier, text, userName: userNameReference.current };
    try {
      const response: ReviewResponse = await postApiJson<ReviewResponse>(request);
      if (response.error) reportError(response.error);
      else if (response.events) applyEvents(response.events, response.serverTime);
      return !response.error;
    } catch (error) {
      reportError("No se pudo guardar el comentario: " + (error instanceof Error ? error.message : String(error)));
      return false;
    }
  }, [applyEvents, reportError]);

  const sendRelocation = useCallback(async (eventIdentifier: string, coordinates: LatitudeLongitude | null): Promise<boolean> => {
    const request: RelocateRequest = { action: "relocate", eventIdentifier, coordinates, userName: userNameReference.current };
    try {
      const response: ReviewResponse = await postApiJson<ReviewResponse>(request);
      if (response.error) reportError(response.error);
      else if (response.events) applyEvents(response.events, response.serverTime);
      return !response.error;
    } catch (error) {
      reportError("No se pudo guardar la ubicación: " + (error instanceof Error ? error.message : String(error)));
      return false;
    }
  }, [applyEvents, reportError]);

  const sendSolved = useCallback(async (eventIdentifiers: string[], isSolved: boolean): Promise<boolean> => {
    const request: SolveRequest = { action: "solve", eventIdentifiers, isSolved, userName: userNameReference.current };
    try {
      const response: ReviewResponse = await postApiJson<ReviewResponse>(request);
      if (response.error) reportError(response.error);
      else if (response.events) applyEvents(response.events, response.serverTime);
      return !response.error;
    } catch (error) {
      reportError("No se pudo guardar: " + (error instanceof Error ? error.message : String(error)));
      return false;
    }
  }, [applyEvents, reportError]);

  const sendKind = useCallback(async (eventIdentifiers: string[], kind: PriorityEventKind): Promise<boolean> => {
    const request: ChangeKindRequest = { action: "changeKind", eventIdentifiers, kind, userName: userNameReference.current };
    try {
      const response: ReviewResponse = await postApiJson<ReviewResponse>(request);
      if (response.error) reportError(response.error);
      else if (response.events) applyEvents(response.events, response.serverTime);
      return !response.error;
    } catch (error) {
      reportError("No se pudo guardar: " + (error instanceof Error ? error.message : String(error)));
      return false;
    }
  }, [applyEvents, reportError]);

  const sendPosted = useCallback(async (eventIdentifiers: string[]): Promise<boolean> => {
    const request: PostedRequest = { action: "posted", eventIdentifiers, userName: userNameReference.current };
    try {
      const response: ReviewResponse = await postApiJson<ReviewResponse>(request);
      if (response.error) reportError(response.error);
      else if (response.events) applyEvents(response.events, response.serverTime);
      return !response.error;
    } catch (error) {
      reportError("No se pudo guardar: " + (error instanceof Error ? error.message : String(error)));
      return false;
    }
  }, [applyEvents, reportError]);

  return {
    sendComment,
    sendKind,
    sendPosted,
    sendSolved,
    sendRelocation,
    connectionState,
    wazeSnapshot,
    trackedEvents,
    controllerMarks,
    controllerMarkHistory,
    onlineUserNames,
    lastServerError: serverError,
    sendReview,
    sendView,
    sendControllerMark,
    resetControllerMarks,
    refreshWaze,
  };
}
