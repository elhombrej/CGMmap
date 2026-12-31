// The marks operators put on Omnia controllers: "on" (green ring), "off" (red ring) or "viewed" (light blue ring,
// someone opened it and nobody marked it yet). The backend shares and keeps them until someone changes or removes
// them (apps-script/ControllerMarks.gs), or until this file finds that the failure they were made for is over. They are
// the operator's word and never change what Omnia reports.
// Operators read them in Spanish ("Encendido" / "Apagado"); "On" on screen is always the status Omnia reports.
// useSharedState.ts loads and sends them; the map pin, the controller popup and the drawer rows show them.

import type { ControllerMark, ControllerMarks, ControllerMarkState, OutdatedControllerMark } from "../../shared/types";
import { NORMAL_CONTROLLER_STATUS, type OmniaController } from "./useControllerStatus";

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

// Omnia's status for a controller it cannot hear.
const NO_COMMUNICATION_STATUS: string = "sin info";
// Omnia's clock and the backend's may differ a little.
const CLOCK_DIFFERENCE_MILLISECONDS: number = 2 * 60000;

// What one reading of Omnia said about a marked controller, kept to compare with the next reading.
export interface MarkedControllerReading {
  markedAt: number;
  isAlarm: boolean;
  lastReportedAt: number | null;
}

// The marked controllers of one reading, by controller id. Its result is the `previous` of the next comparison.
export function readMarkedControllers(controllers: OmniaController[], marks: ControllerMarks): Map<string, MarkedControllerReading> {
  return new Map(
    controllers.flatMap((controller: OmniaController): Array<[string, MarkedControllerReading]> => {
      const mark: ControllerMark | undefined = marks[controller.identifier];
      return mark ? [[controller.identifier, { markedAt: mark.markedAt, isAlarm: controller.isAlarm, lastReportedAt: controller.lastReportedAt }]] : [];
    }),
  );
}

// The marks that speak of a moment that is over, so nobody takes the one of the morning for the failure of the afternoon:
//   - the controller was out of "On" when it was marked and is back in "On", or the other way round;
//   - it is still in "Sin Info", but Omnia heard from it after the mark: it came back and went down again while no map
//     was open to see it.
// Nothing depends on the date: a mark stays for as long as the same failure lasts. Only a mark that was already there in
// the previous reading is judged, because a newer one may have been made after Omnia answered this reading.
// Called by useOutdatedControllerMarks.ts.
export function findOutdatedControllerMarks(controllers: OmniaController[], marks: ControllerMarks, previous: Map<string, MarkedControllerReading>): OutdatedControllerMark[] {
  return controllers.flatMap((controller: OmniaController): OutdatedControllerMark[] => {
    const mark: ControllerMark | undefined = marks[controller.identifier];
    const previousReading: MarkedControllerReading | undefined = previous.get(controller.identifier);
    if (!mark || previousReading?.markedAt !== mark.markedAt) return [];
    // A mark from before 2.87.0 does not say the status it was made in: only a change seen from here counts.
    const wasMadeInAlarm: boolean = mark.status === undefined ? previousReading.isAlarm : mark.status !== NORMAL_CONTROLLER_STATUS;
    const isWithoutCommunication: boolean = [mark.status ?? controller.status, controller.status].every((status: string) => status.trim().toLowerCase() === NO_COMMUNICATION_STATUS);
    const wasHeardAfterMark: boolean =
      isWithoutCommunication &&
      controller.lastReportedAt !== null &&
      // A time that moves while the controller is down would not be the moment it went down.
      controller.lastReportedAt === previousReading.lastReportedAt &&
      controller.lastReportedAt > mark.markedAt + CLOCK_DIFFERENCE_MILLISECONDS;
    return wasMadeInAlarm !== controller.isAlarm || wasHeardAfterMark ? [{ controllerIdentifier: controller.identifier, markedAt: mark.markedAt }] : [];
  });
}
