// The Omnia controllers that are down and that nobody marked "Encendido" or "Apagado": a camera bus that passes by is the
// way to see how the traffic lights are. Like the operator's own points (ownPoints.ts), each one is handed around as a
// TrackedEvent, so useIncidentApproaches.ts finds its buses and useBusNotices.ts announces them. They are not recorded.
// src/App.tsx builds the list; `isDownController` tells them apart where it matters.

import type { ControllerMark, ControllerMarks, TrackedEvent } from "../../shared/types";
import type { OmniaController } from "../controllers/useControllerStatus";
import { controllerStatusColor } from "../map/mapLayers";

const DOWN_CONTROLLER_PREFIX: string = "controller:";

export function isDownController(incidentIdentifier: string): boolean {
  return incidentIdentifier.startsWith(DOWN_CONTROLLER_PREFIX);
}

export function downControllerIdentifier(controllerIdentifier: string): string {
  return DOWN_CONTROLLER_PREFIX + controllerIdentifier;
}

// Omnia's id of the controller behind one of these events.
export function controllerIdentifierOf(incidentIdentifier: string): string {
  return incidentIdentifier.slice(DOWN_CONTROLLER_PREFIX.length);
}

// A controller that somebody only opened still waits for its mark.
export function listUnmarkedDownControllers(controllers: OmniaController[], marks: ControllerMarks): TrackedEvent[] {
  return controllers
    .filter((controller: OmniaController) => {
      const mark: ControllerMark | undefined = marks[controller.identifier];
      return controller.isAlarm && (!mark || mark.state === "viewed");
    })
    .map((controller: OmniaController): TrackedEvent => {
      const downSince: number = controller.alarmSince ?? controller.lastReportedAt ?? 0;
      return {
        identifier: downControllerIdentifier(controller.identifier),
        // The type asks for one of the two; nothing about a controller depends on it.
        kind: "stopped",
        label: `Controlador ${controller.shortNumber}`,
        iconName: "traffic-light",
        color: controllerStatusColor(controller.status),
        street: controller.intersection,
        city: "",
        description: "",
        coordinates: controller.coordinates,
        publishedAt: downSince,
        firstSeenAt: downSince,
        lastSeenAt: downSince,
        isActive: true,
        endedAt: null,
        review: null,
      };
    });
}
