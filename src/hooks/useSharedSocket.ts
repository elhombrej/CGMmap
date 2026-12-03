// Connects the browser to the server's WebSocket (/ws) and exposes the shared live state:
// the parsed Waze feed, the tracked accidents/stopped vehicles with reviews, and who is online.
// src/App.tsx calls this hook once; the map, the alerts drawer and the popups all read from it,
// and `sendReview` is what the "Visto" / "No ubicable" popup buttons call.

import { useCallback, useEffect, useRef, useState } from "react";
import type { ClientMessage, ReviewStatus, ServerMessage, TrackedEvent, WazeSnapshot } from "../../shared/types";

export type ConnectionState = "connecting" | "online" | "offline";

export interface SharedSocketState {
  connectionState: ConnectionState;
  wazeSnapshot: WazeSnapshot | null;
  trackedEvents: TrackedEvent[];
  onlineUserNames: string[];
  lastServerError: string | null;
  sendReview: (eventIdentifier: string, status: ReviewStatus | null) => void;
}

// `onNewEvents` is called with events that appeared since the previous poll, so App can show toasts and play a sound.
export function useSharedSocket(userName: string, onNewEvents: (events: TrackedEvent[]) => void): SharedSocketState {
  const [connectionState, setConnectionState] = useState<ConnectionState>("connecting");
  const [wazeSnapshot, setWazeSnapshot] = useState<WazeSnapshot | null>(null);
  const [trackedEvents, setTrackedEvents] = useState<TrackedEvent[]>([]);
  const [onlineUserNames, setOnlineUserNames] = useState<string[]>([]);
  const [lastServerError, setLastServerError] = useState<string | null>(null);
  const socketReference = useRef<WebSocket | null>(null);
  const userNameReference = useRef<string>(userName);
  const newEventsCallbackReference = useRef(onNewEvents);
  newEventsCallbackReference.current = onNewEvents;

  // Sends a message only while the socket is open; review clicks while offline are dropped and the UI says so.
  const sendMessage = useCallback((message: ClientMessage): void => {
    const socket: WebSocket | null = socketReference.current;
    if (socket && socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
  }, []);

  // Opens the socket and reconnects with a growing delay (1 s up to 15 s) whenever it drops.
  useEffect(() => {
    let reconnectDelay: number = 1000;
    let reconnectTimer: number | undefined;
    let isUnmounted: boolean = false;

    const connect = (): void => {
      const protocol: string = location.protocol === "https:" ? "wss:" : "ws:";
      const socket: WebSocket = new WebSocket(`${protocol}//${location.host}/ws`);
      socketReference.current = socket;
      setConnectionState("connecting");

      socket.onopen = (): void => {
        reconnectDelay = 1000;
        setConnectionState("online");
        if (userNameReference.current) socket.send(JSON.stringify({ type: "hello", userName: userNameReference.current } satisfies ClientMessage));
      };

      socket.onmessage = (messageEvent: MessageEvent<string>): void => {
        const message: ServerMessage = JSON.parse(messageEvent.data);
        if (message.type === "snapshot") {
          setWazeSnapshot(message.waze);
          setTrackedEvents(message.events);
          setOnlineUserNames(message.onlineUserNames);
        } else if (message.type === "waze") {
          setWazeSnapshot(message.waze);
        } else if (message.type === "events") {
          setTrackedEvents(message.events);
          if (message.newEventIdentifiers.length) {
            const newIdentifiers: Set<string> = new Set(message.newEventIdentifiers);
            newEventsCallbackReference.current(message.events.filter((trackedEvent: TrackedEvent) => newIdentifiers.has(trackedEvent.identifier)));
          }
        } else if (message.type === "presence") {
          setOnlineUserNames(message.onlineUserNames);
        } else if (message.type === "error") {
          setLastServerError(message.message);
        }
      };

      socket.onclose = (): void => {
        if (isUnmounted) return;
        setConnectionState("offline");
        reconnectTimer = window.setTimeout(connect, reconnectDelay);
        reconnectDelay = Math.min(15000, reconnectDelay * 2);
      };
    };

    connect();
    return () => {
      isUnmounted = true;
      window.clearTimeout(reconnectTimer);
      socketReference.current?.close();
    };
  }, []);

  // Tells the server the user's name whenever it is set or changed, so reviews and presence show it.
  useEffect(() => {
    userNameReference.current = userName;
    if (userName) sendMessage({ type: "hello", userName });
  }, [userName, sendMessage]);

  const sendReview = useCallback(
    (eventIdentifier: string, status: ReviewStatus | null): void => sendMessage({ type: "review", eventIdentifier, status }),
    [sendMessage],
  );

  return { connectionState, wazeSnapshot, trackedEvents, onlineUserNames, lastServerError, sendReview };
}
