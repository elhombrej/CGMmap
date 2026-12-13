// "👮‍♂️ Personal policial en el lugar." in the X posts (src/social/xPost.ts): added on its own when the live Waze
// feed has a police report close to the place being published. Waze removes a police report once drivers stop
// confirming it, so being in the current feed already means it is recent; only the distance is checked here.
// src/App.tsx calls this for the selected item with the whole feed, before the area filter, so police reports
// count even where they are not drawn on the map.

import type { LatitudeLongitude, WazeAlertFeature } from "../../shared/types";
import { distanceMeters } from "../map/geometry";

// A police report this close to the incident most likely means the police are attending it.
const POLICE_RADIUS_METERS: number = 150;

export function isPoliceNearby(alerts: WazeAlertFeature[], coordinates: LatitudeLongitude | null): boolean {
  if (!coordinates) return false;
  return alerts.some((alert: WazeAlertFeature) => alert.alertType === "POLICE" && distanceMeters(alert.coordinates, coordinates) <= POLICE_RADIUS_METERS);
}
