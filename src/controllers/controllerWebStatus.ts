// Whether each down controller's web page answers, checked ahead of time so the controller popup already knows
// when it opens ("La web del controlador X está disponible" / "no responde", ControllerWebButton in
// src/components/FeaturePopup.tsx). App.tsx hands this module the controllers out of "On" every time Omnia's
// layer is read (src/controllers/useControllerStatus.ts).
//
// The controllers all sit behind one server (10.210.0.106), so the checks are kept deliberately light, never a
// burst of requests:
// - at most MAXIMUM_CHECKS_AT_ONCE controllers are checked at the same time, with a pause between checks;
// - the usual address is asked first and the cgi page only when that one fails (one request when the web works);
// - a controller is checked again only after RECHECK_AFTER_MILLISECONDS, however often Omnia is read;
// - nothing is asked while the map's tab is hidden, and controllers that came back to "On" leave the queue;
// - everything goes through the CGM Conector extension, and only with its current version.

import { useSyncExternalStore } from "react";
import { connectorState } from "../connector/extensionConnector";
import { findWorkingControllerWebOneByOne } from "./controllerWeb";

const MAXIMUM_CHECKS_AT_ONCE: number = 2;
const PAUSE_BETWEEN_CHECKS_MILLISECONDS: number = 750;
const RECHECK_AFTER_MILLISECONDS: number = 5 * 60 * 1000;

// What is known about one controller's web.
export interface ControllerWebState {
  // "checking": queued or being asked; "available": an address answered; "down": neither answered.
  state: "checking" | "available" | "down";
  // The address that answered, when available.
  address: string | null;
  checkedAt: number;
}

const states: Map<string, ControllerWebState> = new Map();
const listeners: Set<() => void> = new Set();
// Controllers waiting for a check, oldest first, and the ones being asked now.
const queue: string[] = [];
const inFlight: Set<string> = new Set();
// The controllers currently out of "On"; only these are worth checking.
let wantedIdentifiers: Set<string> = new Set();

function notify(): void {
  listeners.forEach((listener: () => void) => listener());
}

function setState(identifier: string, state: ControllerWebState): void {
  states.set(identifier, state);
  notify();
}

// True when the controller has no recent result and is neither queued nor being asked.
function needsCheck(identifier: string): boolean {
  if (inFlight.has(identifier) || queue.includes(identifier)) return false;
  const known: ControllerWebState | undefined = states.get(identifier);
  return !known || known.state === "checking" || Date.now() - known.checkedAt >= RECHECK_AFTER_MILLISECONDS;
}

// Starts checks from the queue while there is room, one pause apart.
function pump(): void {
  if (document.hidden || connectorState() !== "current") return;
  while (inFlight.size < MAXIMUM_CHECKS_AT_ONCE && queue.length > 0) {
    const identifier: string = queue.shift() as string;
    if (!wantedIdentifiers.has(identifier)) continue;
    inFlight.add(identifier);
    if (!states.has(identifier)) setState(identifier, { state: "checking", address: null, checkedAt: 0 });
    void findWorkingControllerWebOneByOne(identifier).then((address: string | null) => {
      inFlight.delete(identifier);
      setState(identifier, { state: address ? "available" : "down", address, checkedAt: Date.now() });
      window.setTimeout(pump, PAUSE_BETWEEN_CHECKS_MILLISECONDS);
    });
  }
}

// Called by App.tsx with the controllers out of "On" each time Omnia is read: queues the ones without a recent
// result and drops the ones that came back.
export function scheduleControllerWebChecks(downIdentifiers: string[]): void {
  wantedIdentifiers = new Set(downIdentifiers);
  for (let index = queue.length - 1; index >= 0; index -= 1) {
    if (!wantedIdentifiers.has(queue[index])) queue.splice(index, 1);
  }
  downIdentifiers.filter(needsCheck).forEach((identifier: string) => queue.push(identifier));
  pump();
}

// A result found by "Abrir web" itself (the click asks both addresses at once) is kept here too.
export function recordControllerWebResult(identifier: string, address: string | null): void {
  setState(identifier, { state: address ? "available" : "down", address, checkedAt: Date.now() });
}

// When the tab comes back to the front, the queue picks up where it stopped.
if (typeof document !== "undefined") {
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) pump();
  });
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// The web state of one controller, for its popup; undefined while it has not been queued.
export function useControllerWebState(identifier: string): ControllerWebState | undefined {
  return useSyncExternalStore(subscribe, () => states.get(identifier));
}
