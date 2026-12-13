// One traffic-light problem can reach the map from three places at once: a report in the intake sheet
// (useTrafficLightReports.ts), an Omnia controller out of "On" (useControllerStatus.ts) and Waze drivers
// reporting a "Semáforo con falla". This file joins them: everything within 60 m of a point is the same
// incident. The popups of all three show the others in a "Fuentes" block (FeaturePopup.tsx), the alerts drawer
// tags its rows with them, and the map hides the Waze fault pins already covered by a sheet report or an
// alarmed controller (App.tsx), so one corner shows one incident.

import type { LatitudeLongitude, WazeAlertFeature } from "../../shared/types";
import type { OmniaController } from "../controllers/useControllerStatus";
import { distanceMeters } from "../map/geometry";
import { wazeAlertKind } from "../waze/wazeKinds";
import type { TrafficLightGroup } from "./useTrafficLightReports";

export const SAME_INCIDENT_METERS: number = 60;

export interface TrafficLightSources {
  // The corner of the intake sheet with reports there (null when none).
  sheetGroup: TrafficLightGroup | null;
  // The Omnia controller of the corner (any status: "On" also tells the operator the controller looks fine).
  controller: OmniaController | null;
  // Waze "Semáforo con falla" reports nearby.
  wazeFaults: WazeAlertFeature[];
}

function nearest<Item>(items: Item[], coordinatesOf: (item: Item) => LatitudeLongitude, point: LatitudeLongitude): Item | null {
  let best: Item | null = null;
  let bestDistance: number = SAME_INCIDENT_METERS;
  items.forEach((item: Item) => {
    const distance: number = distanceMeters(coordinatesOf(item), point);
    if (distance <= bestDistance) {
      best = item;
      bestDistance = distance;
    }
  });
  return best;
}

// The key of a Waze "Semáforo con falla" in the shared traffic-light marks (the same store as the sheet reports'
// "Quitar del mapa", TrafficLights.gs), so removing one hides it for every operator. The backend takes keys of up to
// 32 characters of [\w=-]: "wz=" plus the report's uuid without its dashes, cut to fit. Sheet keys are 16
// characters of web-safe base64, which never hold "=" that early, so the two kinds cannot collide.
export const WAZE_FAULT_KEY_PREFIX: string = "wz=";
export function wazeFaultMarkKey(identifier: string): string {
  return (WAZE_FAULT_KEY_PREFIX + identifier.replace(/[^\w]/g, "")).slice(0, 32);
}

export function isWazeTrafficLightFault(alert: WazeAlertFeature): boolean {
  return !alert.priorityKind && wazeAlertKind(alert) === "trafficLight";
}

export function findTrafficLightSources(
  point: LatitudeLongitude,
  groups: TrafficLightGroup[],
  controllers: OmniaController[],
  wazeAlerts: WazeAlertFeature[],
): TrafficLightSources {
  return {
    sheetGroup: nearest(groups, (group: TrafficLightGroup) => group.coordinates, point),
    controller: nearest(controllers, (controller: OmniaController) => controller.coordinates, point),
    wazeFaults: wazeAlerts.filter((alert: WazeAlertFeature) => isWazeTrafficLightFault(alert) && distanceMeters(alert.coordinates, point) <= SAME_INCIDENT_METERS),
  };
}
