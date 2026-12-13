// Cameras from Omnia (the same intranet server as the controllers, 10.210.0.107), read through the CGM Conector
// extension like src/controllers/useControllerStatus.ts. They never raise toasts, sounds, browser notices or
// Recientes rows. MapView draws only the down ones, and only while the "Cámaras Omnia" switch is on;
// ControllerPopup says whether the camera at the same corner as a failing controller is down too.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { connectorFetchText, isConnectorInstalled } from "../connector/extensionConnector";
import { mercatorToLatitudeLongitude } from "../controllers/useControllerStatus";
import { distanceMeters } from "../map/geometry";

const OMNIA_CAMERAS_URL: string = "http://10.210.0.107/Omnia/WebDesktopApp/MapViewHandler.ashx?target=layer&layerid=cameras&view=1|1|1|1&refresh=0";
// Cameras change less than controllers and nothing is announced, so a slower poll is enough.
const POLL_MILLISECONDS: number = 60000;
// How close a camera must be to a controller to count as "the camera of that corner".
export const SAME_CORNER_METERS: number = 90;
// Status words Omnia may use for a camera that does not work. "Sin Información" alone is not down: Omnia sends
// it for nearly every camera, so it says nothing about the camera itself.
const DOWN_STATUS_PATTERN: RegExp = /desconect|offline|fuera de l[ií]nea|sin conexi|falla|error|ca[ií]d|no responde/i;

// One camera as the map uses it.
export interface OmniaCamera {
  // Omnia's camera id ("115").
  identifier: string;
  // "Cámara 115", trimmed.
  name: string;
  // Where it points, "Túnel salida Berro".
  description: string;
  model: string;
  coordinates: LatitudeLongitude;
  // Omnia's status text, as sent ("Sin Información", …).
  status: string;
  activeAlarmCount: number;
  // Omnia's own time of the last status, as sent ("08/01/2025 14:11:43").
  statusTime: string;
  // Down: it has active alarms in Omnia, or its status says it is disconnected or failing.
  isDown: boolean;
}

export interface OmniaCameraStatus {
  cameras: OmniaCamera[];
  downCount: number;
  errorMessage: string;
  loadedAt: number | null;
}

// The part of one GeoJSON feature of Omnia's camera layer this module reads.
interface OmniaCameraFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    id?: string;
    title?: string;
    description?: string;
    model?: string;
    status?: string;
    activealarms?: string | number;
    condition?: number;
    time?: string;
  };
}

// Reads Omnia's answer into cameras.
export function parseOmniaCameras(text: string): OmniaCamera[] {
  const answer: { features?: OmniaCameraFeature[] } = JSON.parse(text);
  if (!Array.isArray(answer.features)) throw new Error("Omnia respondió sin cámaras (¿sesión vencida?)");
  return answer.features.flatMap((feature: OmniaCameraFeature) => {
    const properties = feature.properties;
    const point = feature.geometry?.coordinates;
    if (!properties?.id || !point || point.length < 2) return [];
    const status: string = (properties.status ?? "").trim() || "Sin estado";
    const activeAlarmCount: number = Number(properties.activealarms) || 0;
    return [{
      identifier: properties.id,
      name: (properties.title ?? "").trim() || `Cámara ${properties.id}`,
      description: (properties.description ?? "").trim(),
      model: (properties.model ?? "").trim(),
      coordinates: mercatorToLatitudeLongitude(point[0], point[1]),
      status,
      activeAlarmCount,
      statusTime: (properties.time ?? "").trim(),
      isDown: activeAlarmCount > 0 || DOWN_STATUS_PATTERN.test(status),
    }];
  });
}

// The cameras at the same corner as a point (a controller), nearest first.
export function camerasNear(cameras: OmniaCamera[], coordinates: LatitudeLongitude): OmniaCamera[] {
  return cameras
    .map((camera: OmniaCamera) => ({ camera, meters: distanceMeters(camera.coordinates, coordinates) }))
    .filter((entry) => entry.meters <= SAME_CORNER_METERS)
    .sort((first, second) => first.meters - second.meters)
    .map((entry) => entry.camera);
}

// Polls Omnia's camera layer whenever the CGM Conector is there. Failures are kept quiet (the controllers
// already report a missing session or extension); they only show next to the "Cámaras Omnia" switch.
// One camera that went down, or came back, since the previous read. On the first read, every camera already down
// counts as a change (hasGoneDown true), so the operator hears about them once.
export interface OmniaCameraChange {
  camera: OmniaCamera;
  hasGoneDown: boolean;
}

export function useOmniaCameras(onChange?: (changes: OmniaCameraChange[]) => void): OmniaCameraStatus {
  const [status, setStatus] = useState<OmniaCameraStatus>({ cameras: [], downCount: 0, errorMessage: "", loadedAt: null });
  const onChangeReference = useRef(onChange);
  onChangeReference.current = onChange;

  useEffect(() => {
    let isCancelled: boolean = false;
    // Which cameras were down at the previous read; null until the first read succeeds.
    let previouslyDown: Set<string> | null = null;
    const poll = async (): Promise<void> => {
      if (!isConnectorInstalled()) {
        setStatus((previous: OmniaCameraStatus) => ({ ...previous, errorMessage: "falta la extensión CGM Conector" }));
        return;
      }
      try {
        const cameras: OmniaCamera[] = parseOmniaCameras(await connectorFetchText(OMNIA_CAMERAS_URL));
        if (isCancelled) return;
        const changes: OmniaCameraChange[] = cameras
          .filter((camera: OmniaCamera) => (previouslyDown ? camera.isDown !== previouslyDown.has(camera.identifier) : camera.isDown))
          .map((camera: OmniaCamera) => ({ camera, hasGoneDown: camera.isDown }));
        previouslyDown = new Set(cameras.filter((camera: OmniaCamera) => camera.isDown).map((camera: OmniaCamera) => camera.identifier));
        if (changes.length > 0) onChangeReference.current?.(changes);
        setStatus({ cameras, downCount: cameras.filter((camera: OmniaCamera) => camera.isDown).length, errorMessage: "", loadedAt: Date.now() });
      } catch (error) {
        if (isCancelled) return;
        const message: string = error instanceof SyntaxError || /HTTP 40[13]\b|sesión vencida/.test(String(error)) ? "iniciá sesión en Omnia" : error instanceof Error ? error.message : String(error);
        setStatus((previous: OmniaCameraStatus) => ({ ...previous, errorMessage: message }));
      }
    };
    void poll();
    const timer: number = window.setInterval(() => void poll(), POLL_MILLISECONDS);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  return status;
}
