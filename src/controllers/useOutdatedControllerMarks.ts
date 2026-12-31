// Takes the operators' marks off the controllers whose failure is over. Only browsers with the CGM Conector can read Omnia,
// so each of them compares every reading (useControllerStatus.ts) with the one before and tells the backend which marks are
// outdated (`resetControllerMarks` in src/hooks/useSharedState.ts); the backend ignores the repeated ones.
// src/App.tsx calls it once.

import { useEffect, useRef } from "react";
import type { ControllerMarks, OutdatedControllerMark } from "../../shared/types";
import { findOutdatedControllerMarks, readMarkedControllers, type MarkedControllerReading } from "./controllerMarks";
import type { ControllerStatus } from "./useControllerStatus";

export function useOutdatedControllerMarks({ controllers, loadedAt }: ControllerStatus, marks: ControllerMarks, resetControllerMarks: (outdatedMarks: OutdatedControllerMark[]) => void): void {
  const previousReference = useRef<Map<string, MarkedControllerReading>>(new Map());
  const marksReference = useRef<ControllerMarks>(marks);
  marksReference.current = marks;
  // Runs once per good reading: a failed one keeps the same `loadedAt`, and a new mark alone is not a reason to judge it.
  useEffect(() => {
    if (!loadedAt) return;
    const outdatedMarks: OutdatedControllerMark[] = findOutdatedControllerMarks(controllers, marksReference.current, previousReference.current);
    previousReference.current = readMarkedControllers(controllers, marksReference.current);
    if (outdatedMarks.length) resetControllerMarks(outdatedMarks);
  }, [controllers, loadedAt, resetControllerMarks]);
}
