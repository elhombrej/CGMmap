// The web page of an Omnia controller on the CGM network, opened from the controller popup ("Abrir web",
// src/components/FeaturePopup.tsx).
//
// Each controller answers at http://10.210.0.106/c{Omnia id}/ (the final "/" matters), but a few (6007, 20042…)
// only on their cgi page, http://10.210.0.106/c{id}/cgi-bin/web.cgi?pageid=page. Nothing in the number says
// which, so with the CGM Conector extension (1.2.0 or newer, which may read 10.210.0.106) the map asks both and
// opens the first that answers; if neither answers, the controller's web service is down.
//
// The page cannot be shown inside the map: the map is https and the controller is plain http, and browsers
// block an http page inside an https one. It opens in its own window instead.

import { connectorFetchText } from "../connector/extensionConnector";

const CONTROLLER_WEB_HOST: string = "http://10.210.0.106";
// How long each address may take to answer before it counts as down.
const ANSWER_TIMEOUT_MILLISECONDS: number = 8000;

// The two addresses a controller may answer on, most common first.
export function controllerWebAddresses(identifier: string): string[] {
  return [`${CONTROLLER_WEB_HOST}/c${identifier}/`, `${CONTROLLER_WEB_HOST}/c${identifier}/cgi-bin/web.cgi?pageid=page`];
}

// True when the address answers (HTTP 2xx) within the time limit.
async function answers(address: string): Promise<boolean> {
  const timeout: Promise<boolean> = new Promise((resolve) => window.setTimeout(() => resolve(false), ANSWER_TIMEOUT_MILLISECONDS));
  const request: Promise<boolean> = connectorFetchText(address).then(
    () => true,
    () => false,
  );
  return Promise.race([request, timeout]);
}

// Asks both addresses at once and returns the first one, in the order above, that answers; null when none does.
export async function findWorkingControllerWeb(identifier: string): Promise<string | null> {
  const addresses: string[] = controllerWebAddresses(identifier);
  const results: boolean[] = await Promise.all(addresses.map(answers));
  return addresses.find((_address: string, index: number) => results[index]) ?? null;
}
