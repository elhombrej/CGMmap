// The dev site's log. It records what the page asked the bus camera server and what came back, plus the page's own
// errors, and sends it to the map's backend (apps-script/DiagnosticLog.gs), where it can be read from outside the CGM
// network. It does nothing on the operators' site or in local development: only builds with VITE_SITE_LABEL record.
//
// Passwords, session keys, tokens and user names never enter the log. Callers pass only what is safe, and `redact`
// below removes secrets from any address that slips into an error message. src/busCameras/busCameraApi.ts and
// src/components/BusCameraVideo.tsx add the entries; src/main.tsx starts the recording of page errors.

import { postApiJson, readAuthToken } from "./api";

const IS_RECORDING: boolean = Boolean(import.meta.env.VITE_SITE_LABEL);
const SEND_DELAY_MILLISECONDS: number = 4000;
const MAXIMUM_PENDING_ENTRIES: number = 100;
// Tells apart two browser tabs in the log, without naming anyone.
const TAB_IDENTIFIER: string = Math.random().toString(36).slice(2, 6);

const pendingEntries: string[] = [];
let sendTimer: number | undefined;

// The fields of the platform's records whose values help to understand it. Every other field is logged by name only,
// because a record may carry personal data such as a driver's name or a phone number.
const FIELDS_WITH_VALUES: Set<string> = new Set([
  "terid", "carlicence", "carlicense", "channelcount", "gpslat", "gpslng", "gpstime", "time", "speed", "recordspeed", "direction", "state", "online", "en", "cname",
]);

// Removes the value of any secret parameter ("password=…", "key=…", "token=…", "username=…") from a text.
export function redact(text: string): string {
  return text.replace(/((?:password|username|key|token|guid)["']?\s*[=:]\s*["']?)[^&\s"',}]+/gi, "$1***");
}

// Describes a server's answer by its shape: how many records, the fields of the first one and the safe values.
export function describeAnswer(data: unknown): string {
  if (Array.isArray(data)) return `${data.length} registros${data.length ? `; primero: ${describeAnswer(data[0])}` : ""}`;
  if (typeof data !== "object" || data === null) return data === null || data === undefined ? "sin datos" : `un ${typeof data}`;
  return Object.entries(data as Record<string, unknown>)
    .map(([name, value]: [string, unknown]) => (FIELDS_WITH_VALUES.has(name) ? `${name}=${JSON.stringify(value)}` : Array.isArray(value) ? `${name}[${value.length}]` : `${name}(${typeof value})`))
    .join(", ");
}

// Sends what is pending. A failed send puts the entries back, to go with the next one.
async function sendPendingEntries(): Promise<void> {
  sendTimer = undefined;
  if (!readAuthToken()) return; // not signed in to the map: the entries wait for the next record
  const entries: string[] = pendingEntries.splice(0);
  try {
    const answer: { error?: string } = await postApiJson<{ error?: string }>({ action: "diagnosticLog", entries });
    if (answer.error) throw new Error(answer.error);
  } catch {
    pendingEntries.unshift(...entries);
    pendingEntries.splice(0, Math.max(0, pendingEntries.length - MAXIMUM_PENDING_ENTRIES));
  }
}

// Adds one line to the log, with the time, the version and the tab.
export function recordDiagnostic(text: string): void {
  if (!IS_RECORDING) return;
  pendingEntries.push(`${new Date().toISOString()} v${__APP_VERSION__} ${TAB_IDENTIFIER} ${redact(text)}`);
  if (pendingEntries.length > MAXIMUM_PENDING_ENTRIES) pendingEntries.shift();
  sendTimer = sendTimer ?? window.setTimeout(() => void sendPendingEntries(), SEND_DELAY_MILLISECONDS);
}

const REPEATED_GAP_MILLISECONDS: number = 60000;
const lastRecordedAtBySubject: Map<string, number> = new Map();

// Same, for what happens every few seconds: at most one line a minute per subject, so it does not push the rest out.
export function recordRepeatedDiagnostic(subject: string, text: string): void {
  if (Date.now() - (lastRecordedAtBySubject.get(subject) ?? 0) < REPEATED_GAP_MILLISECONDS) return;
  lastRecordedAtBySubject.set(subject, Date.now());
  recordDiagnostic(`${subject}: ${text}`);
}

// Records the page's uncaught errors from now on. Called once by src/main.tsx.
export function startRecordingPageErrors(): void {
  if (!IS_RECORDING) return;
  window.addEventListener("error", (errorEvent: ErrorEvent) => recordDiagnostic(`error de la página: ${errorEvent.message}`));
  window.addEventListener("unhandledrejection", (rejection: PromiseRejectionEvent) => recordDiagnostic(`error de la página: ${String(rejection.reason)}`));
}
