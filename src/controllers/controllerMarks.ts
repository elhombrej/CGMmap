// The marks operators put on Omnia controllers: "on" (green ring), "off" (red ring) or "viewed" (light blue ring,
// someone opened it and nobody marked it yet). The backend shares and keeps them until someone changes or removes
// them (apps-script/ControllerMarks.gs). They are the operator's word and never change what Omnia reports.
// Operators read them in Spanish ("Encendido" / "Apagado"); "On" on screen is always the status Omnia reports.
// useSharedState.ts loads and sends them; the map pin, the controller popup and the drawer rows show them.

import type { ControllerMark, ControllerMarks, ControllerMarkState } from "../../shared/types";

export const CONTROLLER_MARK_LABELS: Record<ControllerMarkState, string> = { on: "Marcado encendido", off: "Marcado apagado", viewed: "Abierto" };

// The same state classes the incidents use in theme.css, so both share the green, the red and the light blue.
export const CONTROLLER_MARK_CLASSES: Record<ControllerMarkState, string> = { on: "is-confirmed", off: "is-not-found", viewed: "is-viewed" };

// A click the backend has not echoed back yet. `mark` is null when the click removed the mark.
export interface PendingControllerMark {
  mark: ControllerMark | null;
  clickedAt: number;
}

// True when the backend's list already reflects the click. Any mark confirms "viewed", which never replaces one.
function isMarkConfirmed(serverMark: ControllerMark | undefined, localMark: ControllerMark | null): boolean {
  if (!localMark) return !serverMark;
  if (localMark.state === "viewed") return Boolean(serverMark);
  return serverMark?.state === localMark.state && serverMark.userName === localMark.userName;
}

// Lays the pending clicks over a list from the backend, so a poll that left before a click cannot undo it on screen.
// Forgets (deletes from `pendingMarks`) the ones already confirmed or older than `lifetimeMilliseconds`.
// Called by useSharedState.ts with every list it receives.
export function overlayPendingControllerMarks(serverMarks: ControllerMarks, pendingMarks: Map<string, PendingControllerMark>, now: number, lifetimeMilliseconds: number): ControllerMarks {
  const marks: ControllerMarks = { ...serverMarks };
  pendingMarks.forEach((pending: PendingControllerMark, controllerIdentifier: string) => {
    if (isMarkConfirmed(serverMarks[controllerIdentifier], pending.mark) || now - pending.clickedAt > lifetimeMilliseconds) pendingMarks.delete(controllerIdentifier);
    else if (pending.mark) marks[controllerIdentifier] = pending.mark;
    else delete marks[controllerIdentifier];
  });
  return marks;
}
