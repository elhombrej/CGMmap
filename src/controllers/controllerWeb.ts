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

// What happened to one address: still asked, answered, or no answer within the time limit.
export type AddressState = "checking" | "answered" | "silent";

// Asks both addresses at once and returns the first one, in the order above, that answers; null when none does.
// It returns as soon as the answer is certain (the usual address answering does not wait for the cgi page).
// `onProgress` reports each address as it settles, for the "Buscando…" window (controllerWebWindow.ts).
export function findWorkingControllerWeb(identifier: string, onProgress?: (index: number, state: AddressState) => void): Promise<string | null> {
  const addresses: string[] = controllerWebAddresses(identifier);
  const states: AddressState[] = addresses.map(() => "checking");
  return new Promise((resolve) => {
    const settle = (): void => {
      // The first address, in order, that answered wins once every address before it has failed.
      for (let index = 0; index < addresses.length; index += 1) {
        if (states[index] === "checking") return;
        if (states[index] === "answered") return resolve(addresses[index]);
      }
      resolve(null);
    };
    addresses.forEach((address: string, index: number) => {
      void answers(address).then((isAnswered: boolean) => {
        states[index] = isAnswered ? "answered" : "silent";
        onProgress?.(index, states[index]);
        settle();
      });
    });
  });
}

// The gentle version for background checks (controllerWebStatus.ts): the usual address first, and the cgi page
// only if that one does not answer, so a controller whose web works costs a single request.
export async function findWorkingControllerWebOneByOne(identifier: string): Promise<string | null> {
  for (const address of controllerWebAddresses(identifier)) {
    if (await answers(address)) return address;
  }
  return null;
}

export { ANSWER_TIMEOUT_MILLISECONDS };
