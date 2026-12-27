// The web service of the bus camera platform (OTTO, a Streamax server on the CGM network). It signs an operator in,
// lists the buses that carry a camera, says which are connected and where they are, and gives the address of a
// camera's live video. src/busCameras/useBusCameras.ts calls everything here except `requestLiveVideoUrl`, which
// src/components/BusCameraVideo.tsx calls when a video opens.
//
// The page talks to the server directly, without the CGM Conector: the server allows other sites (CORS), and Edge
// and Chrome let an https page read an address that is written as a private IP once the operator accepts their
// "local network" permission. That only works while the address below is a number, never a host name.
//
// There is no official documentation at hand. The requests follow public programs that use the same service, so
// every answer is read defensively.

import { describeAnswer, recordDiagnostic } from "../diagnosticLog";

const SERVER_HOST: string = "10.210.2.112";
const SERVICE_ADDRESS: string = `http://${SERVER_HOST}:12056/api/v1/basic`;
// The platform's own web page, offered when something does not work here.
export const BUS_CAMERA_WEB_URL: string = `http://${SERVER_HOST}:12056/`;
// The port of the server's internal video relay ("gt" in the platform's server list); the link request asks for it.
const VIDEO_RELAY_PORT: number = 17891;
// The port that serves the video to browsers ("Live(web)" in the same list).
const WEB_VIDEO_PORT: number = 12060;
const REQUEST_TIMEOUT_MILLISECONDS: number = 20000;
// The code inside an answer that means "correct". A sign-in without a valid user answers 207.
const SUCCESS_CODE: number = 200;

// The server answered, but with a code other than "correct" (wrong user, expired session, bus not connected).
export class BusCameraRefusedError extends Error {
  constructor(public readonly code: number) {
    super(`El servidor de cámaras rechazó el pedido (código ${code})`);
  }
}

// A bus that carries a camera, connected or not.
export interface CameraBus {
  // The recorder's serial number ("00BE003432"), which every request uses.
  identifier: string;
  // What the platform calls the bus ("COETC-0022").
  label: string;
  channelCount: number;
}

export interface CameraBusPosition {
  identifier: string;
  coordinates: [number, number];
  // When the bus measured it. Each bus reports about once a minute, so this is often some seconds old.
  measuredAt: number;
  // Compass degrees and km/h.
  heading: number | null;
  speed: number | null;
}

interface ServiceAnswer {
  errorcode?: number;
  data?: unknown;
}

type LooseRecord = Record<string, unknown>;

// The requests repeated every few seconds are logged at most once a minute while they work, so they do not push
// everything else out of the log.
const REPEATED_PATHS: Set<string> = new Set(["/state/now", "/gps/last"]);
const REPEATED_LOG_GAP_MILLISECONDS: number = 60000;
const lastLoggedAtByPath: Map<string, number> = new Map();

// Sends one request and returns the "data" of the answer. Every function below goes through here.
async function callService(path: string, parameters: Record<string, string>, body?: LooseRecord): Promise<unknown> {
  const query: string = new URLSearchParams(parameters).toString();
  const startedAt: number = Date.now();
  // The dev site's log (src/diagnosticLog.ts): the path and the outcome, never the parameters.
  const record = (outcome: string): void => recordDiagnostic(`buses ${path} (${Date.now() - startedAt} ms): ${outcome}`);
  let response: Response;
  try {
    response = await fetch(`${SERVICE_ADDRESS}${path}${query ? `?${query}` : ""}`, {
      method: body ? "POST" : "GET",
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS),
    });
  } catch (error) {
    record(`sin conexión, ${String(error)}`);
    // The browser gives the same error for "no network" and "permission denied", so the message covers both.
    throw new Error("No se pudo conectar con el servidor de cámaras. Tenés que estar en la red del CGM y permitir el acceso a la red local en el navegador.");
  }
  if (!response.ok) record(`HTTP ${response.status}`);
  if (!response.ok) throw new Error(`El servidor de cámaras respondió con error ${response.status}`);
  const answer = (await response.json()) as ServiceAnswer;
  const isSuccessful: boolean = Number(answer.errorcode) === SUCCESS_CODE;
  if (!isSuccessful || !REPEATED_PATHS.has(path) || startedAt - (lastLoggedAtByPath.get(path) ?? 0) >= REPEATED_LOG_GAP_MILLISECONDS) {
    lastLoggedAtByPath.set(path, startedAt);
    record(`código ${String(answer.errorcode)}, ${describeAnswer(answer.data)}`);
  }
  if (!isSuccessful) throw new BusCameraRefusedError(Number(answer.errorcode));
  return answer.data;
}

// "2026-12-27 15:18:08", in Montevideo time (UTC-3 all year); 0 when it cannot be read.
function parseServerTime(text: unknown): number {
  return Date.parse(`${String(text ?? "").trim().replace(" ", "T")}-03:00`) || 0;
}

function toNumberOrNull(value: unknown): number | null {
  return value === null || value === undefined || value === "" || !Number.isFinite(Number(value)) ? null : Number(value);
}

function toRecords(data: unknown): LooseRecord[] {
  return Array.isArray(data) ? data.filter((item: unknown): item is LooseRecord => typeof item === "object" && item !== null) : [];
}

// Whether this browser may use the local network: "granted", "denied" or "prompt" (it would ask the operator now).
// Browsers without that permission answer "unsupported".
async function readLocalNetworkPermission(): Promise<PermissionState | "unsupported"> {
  try {
    return (await navigator.permissions.query({ name: "local-network-access" as PermissionName })).state;
  } catch {
    return "unsupported";
  }
}

// Whether this computer reaches the camera server. Trying makes the browser ask for the local network permission, so
// an operator who has not answered it yet is only asked when `isInsideNetwork` says the computer is in the
// Intendencia's network. A no-cors request is enough: it settles when the server answers.
export async function canReachBusCameraServer(isInsideNetwork: boolean): Promise<boolean> {
  const permission: PermissionState | "unsupported" = await readLocalNetworkPermission();
  if (permission === "denied" || (permission !== "granted" && !isInsideNetwork)) return false;
  try {
    await fetch(BUS_CAMERA_WEB_URL, { mode: "no-cors", cache: "no-store", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MILLISECONDS) });
    return true;
  } catch {
    return false;
  }
}

// Exchanges the platform's user and password for a session key. The service takes the password as typed:
// a sign-in with it as MD5 text, which some installations of the platform ask for, was refused here (code 206).
export async function signInToBusCameras(userName: string, password: string): Promise<string> {
  const data = (await callService("/key", { username: userName, password })) as LooseRecord | null;
  const sessionKey: string = String(data?.key ?? "");
  if (!sessionKey) throw new Error("El servidor de cámaras no devolvió una sesión");
  return sessionKey;
}

// Every bus this user may see, connected or not.
export async function fetchCameraBuses(sessionKey: string): Promise<CameraBus[]> {
  return toRecords(await callService("/devices", { key: sessionKey }))
    .filter((record: LooseRecord) => Boolean(record.terid))
    .map((record: LooseRecord) => ({
      identifier: String(record.terid),
      label: String(record.carlicence || record.carlicense || record.terid),
      channelCount: Math.max(1, Number(record.channelcount) || 1),
    }));
}

// The identifiers of the buses that are connected right now. An empty list in the request means "all of them".
export async function fetchConnectedIdentifiers(sessionKey: string): Promise<string[]> {
  return toRecords(await callService("/state/now", {}, { key: sessionKey, terid: [] }))
    .filter((record: LooseRecord) => Boolean(record.terid))
    .map((record: LooseRecord) => String(record.terid));
}

// The last position of each of the given buses. Buses without a GPS fix (0, 0) are left out.
export async function fetchCameraBusPositions(sessionKey: string, identifiers: string[]): Promise<CameraBusPosition[]> {
  if (!identifiers.length) return [];
  return toRecords(await callService("/gps/last", {}, { key: sessionKey, terid: identifiers }))
    .map((record: LooseRecord) => ({
      identifier: String(record.terid ?? ""),
      coordinates: [Number(record.gpslat), Number(record.gpslng)] as [number, number],
      measuredAt: parseServerTime(record.gpstime),
      heading: toNumberOrNull(record.direction),
      speed: toNumberOrNull(record.speed),
    }))
    .filter(
      ({ identifier, coordinates: [latitude, longitude] }: CameraBusPosition) =>
        identifier !== "" && Number.isFinite(latitude) && Number.isFinite(longitude) && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180 && (latitude !== 0 || longitude !== 0),
    );
}

// The address of one camera's live video (FLV over http), without sound. It carries a token of its own, so it is
// asked for every time a video opens and never stored.
export async function requestLiveVideoUrl(sessionKey: string, busIdentifier: string, channel: number): Promise<string> {
  const data = (await callService("/live/video", {
    key: sessionKey,
    terid: busIdentifier,
    chl: String(channel),
    audio: "0",
    // The same stream the platform's own web page asks for.
    st: "1",
    port: String(VIDEO_RELAY_PORT),
  })) as LooseRecord | null;
  if (!data?.url) throw new Error("El servidor de cámaras no devolvió el video");
  const videoUrl: URL = new URL(String(data.url), SERVICE_ADDRESS);
  // The server may name itself by its internal address, which would point to the operator's own PC.
  if (videoUrl.hostname === "127.0.0.1" || videoUrl.hostname === "localhost") videoUrl.hostname = SERVER_HOST;
  // The link comes with the relay's port, where a browser gets no video; the platform's own page uses this one.
  videoUrl.port = String(WEB_VIDEO_PORT);
  const relay: string = `${videoUrl.searchParams.get("svrip")}:${videoUrl.searchParams.get("svrport")}`;
  recordDiagnostic(`buses video ${videoUrl.origin}${videoUrl.pathname}, parámetros: ${[...videoUrl.searchParams.keys()].join(", ")}; relé ${relay}`);
  return videoUrl.toString();
}
