// Traffic-light controllers from Omnia (the CGM's signal control system, on the intranet at 10.210.0.107).
// While the "Controladores Omnia" switch is on, this hook polls Omnia's map layer every POLL_MILLISECONDS
// through the CGM Conector extension (src/connector/extensionConnector.ts), because the page itself cannot
// read a plain-http intranet address. Every controller whose status is anything but "On" counts as an alarm
// (Sin Info, Oscuro, Intermitente, Partial Flash, Todo Rojo, Failure Mode, Partial Dark, Power Up, or any
// status Omnia adds later). src/App.tsx turns the changes into toasts and browser notices; MapView draws the
// alarmed controllers; the alerts drawer lists them.

import { useEffect, useRef, useState } from "react";
import type { LatitudeLongitude } from "../../shared/types";
import { isConnectorInstalled } from "../connector/extensionConnector";
import { omniaFetchText } from "./omniaSession";

// Omnia's own page. The controllers only load while this browser has an open session there: omniaSession.ts opens one by
// itself, and when it cannot, the operator signs in here.
export const OMNIA_LOGIN_URL: string = "http://10.210.0.107/Omnia/";
// Shown when Omnia refuses the request (HTTP 401 or 403) or answers with its sign-in page instead of data.
export const OMNIA_LOGIN_MESSAGE: string = "Iniciá sesión en Omnia en este navegador para ver los controladores";
const OMNIA_CONTROLLERS_URL: string = "http://10.210.0.107/Omnia/WebDesktopApp/MapViewHandler.ashx?target=layer&layerid=controllers&view=1|1|1|1&refresh=1";
const POLL_MILLISECONDS: number = 20000;
// The only status that means the controller works normally.
export const NORMAL_CONTROLLER_STATUS: string = "On";
// Earth radius used by Omnia's web-mercator coordinates (EPSG:3857).
const MERCATOR_RADIUS_METERS: number = 6378137;

// One controller as the map uses it.
export interface OmniaController {
  // Omnia's controller id ("14003"), unique in the layer.
  identifier: string;
  // The number before "-1" in the title ("6022-1 (ITC-2) 6.22" → "6022"): the code the CGM sheets use (serviceNumbers.ts).
  // Not always the controller id, which Omnia sometimes numbers differently ("6023").
  codeNumber: string;
  // The number operators use, from the title "14003-1 (ITC-2) 14.3" → "14.3" (falls back to the id).
  shortNumber: string;
  // The corner, "Garzon y San Quintin".
  intersection: string;
  coordinates: LatitudeLongitude;
  // Omnia's status text, as sent ("On", "Sin Info", "Oscuro", …).
  status: string;
  isAlarm: boolean;
  roadsideUnitStatus: string;
  plan: string;
  activeAlarmCount: number;
  // When this browser first saw the current alarm; null if it was already alarmed when monitoring started.
  alarmSince: number | null;
  // Omnia's "Tiempo" column: when the controller last reported a status. For a controller that is down this is the
  // last time it was heard from, so the largest value is the one that went down most recently. Null if unknown.
  lastReportedAt: number | null;
}

// A controller whose status changed between two polls (or was alarmed on the first poll).
export interface ControllerChange {
  controller: OmniaController;
  previousStatus: string | null;
}

export interface ControllerStatus {
  controllers: OmniaController[];
  alarmCount: number;
  errorMessage: string;
  loadedAt: number | null;
}

// The part of one GeoJSON feature of Omnia's layer this module reads.
interface OmniaFeature {
  geometry?: { coordinates?: [number, number] };
  properties?: {
    controllerid?: string;
    title?: string;
    description?: string;
    controllerstatus?: string;
    roadsideunitstatus?: string;
    roadsideunitplan?: string;
    activealarms?: number;
  };
}

// Converts Omnia's web-mercator metres to latitude and longitude.
export function mercatorToLatitudeLongitude(x: number, y: number): LatitudeLongitude {
  const longitude: number = (x / MERCATOR_RADIUS_METERS) * (180 / Math.PI);
  const latitude: number = (2 * Math.atan(Math.exp(y / MERCATOR_RADIUS_METERS)) - Math.PI / 2) * (180 / Math.PI);
  return [latitude, longitude];
}

// Reads Omnia's answer into controllers. The alarm-since times are filled in by the hook.
export function parseOmniaControllers(text: string): Array<Omit<OmniaController, "alarmSince" | "lastReportedAt">> {
  const answer: { features?: OmniaFeature[] } = JSON.parse(text);
  if (!Array.isArray(answer.features)) throw new Error("Omnia respondió sin controladores (¿sesión vencida?)");
  return answer.features.flatMap((feature: OmniaFeature) => {
    const properties = feature.properties;
    const point = feature.geometry?.coordinates;
    if (!properties?.controllerid || !point || point.length < 2) return [];
    const status: string = (properties.controllerstatus ?? "").trim() || "Sin estado";
    const titleNumber: string | undefined = /\)\s*([\d.]+)\s*$/.exec(properties.title ?? "")?.[1];
    const codeNumber: string = /^\s*(\d+)-/.exec(properties.title ?? "")?.[1] ?? properties.controllerid;
    return [{
      identifier: properties.controllerid,
      codeNumber,
      shortNumber: titleNumber ?? properties.controllerid,
      intersection: (properties.description ?? "").trim() || `Controlador ${properties.controllerid}`,
      coordinates: mercatorToLatitudeLongitude(point[0], point[1]),
      status,
      isAlarm: status !== NORMAL_CONTROLLER_STATUS,
      roadsideUnitStatus: properties.roadsideunitstatus ?? "",
      plan: (properties.roadsideunitplan ?? "").trim(),
      activeAlarmCount: Number(properties.activealarms) || 0,
    }];
  });
}

// Omnia's controller grid (the "Controladores" table of System Overview). Unlike the map layer it carries the
// "Tiempo" column. The area list is the one the CGM's Omnia account uses.
const OMNIA_CONTROLLER_GRID_URL: string = "http://10.210.0.107/Omnia/WebDesktopApp/SystemOverview.aspx/GetControllers";
const OMNIA_CONTROLLER_GRID_BODY: string = JSON.stringify({ filterAreas: "AreaID IN (2,10,11,17,18,19,104,105,112,113,114,115,116,117,118,119,120,121,122,125,126,128,131,132,133)" });

// Reads the grid answer into "last reported" milliseconds per code number ("14003"). Each row is an array:
// row[2] is the code (" 14003-1") and row[6] the .NET date "\/Date(1797701863000)\/" (milliseconds since 1970, UTC).
export function parseOmniaGridTimes(text: string): Map<string, number> {
  const answer: { d?: unknown[][] } = JSON.parse(text);
  const times: Map<string, number> = new Map();
  for (const row of answer.d ?? []) {
    const codeNumber: string | undefined = /^\s*(\d+)-/.exec(String(row[2] ?? ""))?.[1];
    const milliseconds: number = Number(/\d+/.exec(String(row[6] ?? ""))?.[0]);
    if (codeNumber && Number.isFinite(milliseconds)) times.set(codeNumber, milliseconds);
  }
  return times;
}

// Best effort: the list still works, only unordered, if the grid cannot be read.
async function fetchGridTimes(): Promise<Map<string, number>> {
  try {
    return parseOmniaGridTimes(await omniaFetchText(OMNIA_CONTROLLER_GRID_URL, { method: "POST", body: OMNIA_CONTROLLER_GRID_BODY, contentType: "application/json; charset=utf-8" }));
  } catch {
    return new Map();
  }
}

// Polls while `isEnabled` and calls `onChange` with the controllers whose status changed. The first poll
// after switching on reports the ones already alarmed (App groups them in one toast when there are many);
// later polls report only changes: a new alarm, a change between alarm states, or a return to "On".
export function useControllerStatus(isEnabled: boolean, onChange: (changes: ControllerChange[]) => void): ControllerStatus {
  const [status, setStatus] = useState<ControllerStatus>({ controllers: [], alarmCount: 0, errorMessage: "", loadedAt: null });
  const onChangeReference = useRef(onChange);
  onChangeReference.current = onChange;

  useEffect(() => {
    if (!isEnabled) {
      setStatus({ controllers: [], alarmCount: 0, errorMessage: "", loadedAt: null });
      return;
    }
    let isCancelled: boolean = false;
    // Status and alarm-since time per controller from the previous poll; null until the first poll succeeds.
    let previousByIdentifier: Map<string, { status: string; alarmSince: number | null }> | null = null;
    const poll = async (): Promise<void> => {
      if (!isConnectorInstalled()) {
        setStatus((previous: ControllerStatus) => ({ ...previous, errorMessage: "falta la extensión CGM Conector" }));
        return;
      }
      try {
        const [layerText, gridTimes] = await Promise.all([omniaFetchText(OMNIA_CONTROLLERS_URL, {}, (text: string) => text.includes('"features"')), fetchGridTimes()]);
        const parsed = parseOmniaControllers(layerText);
        if (isCancelled) return;
        const now: number = Date.now();
        const isFirstPoll: boolean = previousByIdentifier === null;
        const changes: ControllerChange[] = [];
        const controllers: OmniaController[] = parsed.map((raw) => {
          const previous = previousByIdentifier?.get(raw.identifier);
          const hasChanged: boolean = previous ? previous.status !== raw.status : raw.isAlarm;
          // Keep the start of an alarm across changes between alarm states (Oscuro → Intermitente).
          const alarmSince: number | null = !raw.isAlarm ? null : isFirstPoll ? null : previous && previous.status !== NORMAL_CONTROLLER_STATUS ? previous.alarmSince : now;
          const controller: OmniaController = { ...raw, alarmSince, lastReportedAt: gridTimes.get(raw.codeNumber) ?? null };
          if (hasChanged && (raw.isAlarm || previous)) changes.push({ controller, previousStatus: previous?.status ?? null });
          return controller;
        });
        previousByIdentifier = new Map(controllers.map((controller: OmniaController) => [controller.identifier, { status: controller.status, alarmSince: controller.alarmSince }]));
        setStatus({ controllers, alarmCount: controllers.filter((controller: OmniaController) => controller.isAlarm).length, errorMessage: "", loadedAt: now });
        if (changes.length) onChangeReference.current(changes);
      } catch (error) {
        if (isCancelled) return;
        let message: string = error instanceof Error ? error.message : String(error);
        // An extension older than 1.1.0 does not have Omnia among its addresses.
        if (/no tiene permiso/.test(message)) message = "actualizá la extensión CGM Conector (1.1.0 o más nueva)";
        // Without a session Omnia answers 401, or sends its sign-in page (not JSON) instead of the layer.
        else if (/HTTP 40[13]\b/.test(message) || error instanceof SyntaxError || /sesión vencida/.test(message)) message = OMNIA_LOGIN_MESSAGE;
        setStatus((previous: ControllerStatus) => ({ ...previous, errorMessage: message }));
      }
    };
    void poll();
    const timer: number = window.setInterval(() => void poll(), POLL_MILLISECONDS);
    return () => {
      isCancelled = true;
      window.clearInterval(timer);
    };
  }, [isEnabled]);

  return status;
}
