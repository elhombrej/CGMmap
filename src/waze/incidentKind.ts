// An operator can say that a "vehículo detenido" of Waze is an accident, or the other way round ("Cambiar a…" in
// "Detalle"). The backend keeps Waze's own kind in `kind` and the operator's in `correctedKind`; src/hooks/useSharedState.ts
// puts the operator's one in `kind` for the whole page, so the pin, the lists, the notices and the report all follow it.
// The Waze feed itself does not know about it: src/App.tsx applies the kind of the incident to its alerts.

import type { PriorityEventKind, TrackedEvent, WazeAlertFeature } from "../../shared/types";
import { PRIORITY_COLORS } from "../../shared/wazeParser";

const KIND_LOOKS: Record<PriorityEventKind, { label: string; iconName: string; color: string }> = {
  accident: { label: "Accidente", iconName: "car-front", color: PRIORITY_COLORS.accident },
  stopped: { label: "Vehículo detenido", iconName: "car", color: PRIORITY_COLORS.stopped },
};

export function incidentKindLabel(kind: PriorityEventKind): string {
  return KIND_LOOKS[kind].label;
}

export function otherIncidentKind(kind: PriorityEventKind): PriorityEventKind {
  return kind === "accident" ? "stopped" : "accident";
}

// An event from the backend with the operator's kind in place of Waze's, which stays in `wazeKind`.
export function withCorrectedKind(trackedEvent: TrackedEvent): TrackedEvent {
  const { kind, correctedKind } = trackedEvent;
  if (!correctedKind || correctedKind === kind) return trackedEvent;
  return { ...trackedEvent, ...KIND_LOOKS[correctedKind], kind: correctedKind, wazeKind: kind };
}

// A report of the Waze feed with the kind an operator gave to its incident, if any.
export function withAlertKind(alert: WazeAlertFeature, kind: PriorityEventKind | undefined): WazeAlertFeature {
  return kind ? { ...alert, ...KIND_LOOKS[kind], priorityKind: kind } : alert;
}

// The reports to change when an operator gives an incident another kind. A changed report can share its incident with
// others that Waze always had as that kind: going back only touches the changed ones, and otherwise all of them change.
export function identifiersToChangeKind(incidentIdentifiers: string[], events: TrackedEvent[], kind: PriorityEventKind): string[] {
  const changedBefore: string[] = events
    .filter((trackedEvent: TrackedEvent) => trackedEvent.wazeKind === kind && incidentIdentifiers.includes(trackedEvent.identifier))
    .map((trackedEvent: TrackedEvent) => trackedEvent.identifier);
  return changedBefore.length ? changedBefore : incidentIdentifiers;
}
