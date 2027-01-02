// Local stand-in for the Apps Script backend, used only by `npm run dev`.
//
// In production the React app on GitHub Pages talks straight to Apps Script (apps-script/Code.gs).
// To test locally without redeploying the script, Vite forwards /api/gas to this server
// (vite.config.ts), and this server answers the same requests the same way:
//   GET  /api/gas?src=state&user=Name  -> shared accidents / stopped vehicles with reviews, and who is online
//   POST /api/gas  {"action":"review",…} -> stores a "Visto" / "No ubicable" review
//   POST /api/gas  {"action":"relocate",…} -> stores the corrected point of an event
//   POST /api/gas  {"action":"view",…}   -> records who opened an event (light blue ring)
//   POST /api/gas  {"action":"recording…",…} -> passes the recordings of incidents between browsers (server/recordings.ts)
//   POST /api/gas  {"action":"controllerMark",…} -> stores an On / Off / opened mark of a controller (server/controllerMarks.ts)
//   GET  /api/gas?src=waze|kml|bus|tt…  -> forwarded to the real Apps Script with short shared caches
//
// Like Apps Script, it refreshes the event list from Waze once a minute and keeps every event for
// 24 hours after it was last seen (server/eventTracker.ts), stored in server/sharedCache.ts with a
// JSON snapshot in .cache/ so a restart keeps the reviews.

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { resolve } from "node:path";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

import { parseWazeFeed } from "../shared/wazeParser.js";
import type { ReviewRequest, ReviewResponse, ChangeKindRequest, CommentRequest, RelocateRequest, SolveRequest, ViewRequest, SharedStateResponse, TrackedEvent, WazeSnapshot } from "../shared/types.js";
import { createAdminHandler } from "./admin.js";
import { handleDayReportRequest, readDayReport } from "./dayReport.js";
import { handleOttoAccountRequest } from "./ottoAccounts.js";
import { handleNameVoteRequest, readNameVote } from "./nameVote.js";
import { handleRecordingRequest } from "./recordings.js";
import { handleTravelTimesHistoryRequest, readTravelTimesHistory } from "./travelTimesHistory.js";
import { SharedCache } from "./sharedCache.js";
import { CONTROLLER_MARKS_KEY, createControllerMarkStore, type ControllerMarkStore } from "./controllerMarks.js";
import { EventTracker, EVENT_KEY_PREFIX } from "./eventTracker.js";
import type { PostedRequest } from "../shared/types.js";

// Optional .env file with API_PORT, APPS_SCRIPT_URL and WAZE_POLL_SECONDS (see .env.example).
try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: the defaults below are used.
}

const DEFAULT_APPS_SCRIPT_URL: string =
  "https://script.google.com/macros/s/AKfycbw2bB8nBhtsdeQRYa7_dbTpZdk-dnPzfIuj7wdcZtxI-Lo47EhSULWqAHKtKaGmWHD5/exec";
const APPS_SCRIPT_URL: string = process.env.APPS_SCRIPT_URL || DEFAULT_APPS_SCRIPT_URL;
// API_PORT rather than PORT, because dev tools often set PORT for the web server itself.
const PORT: number = Number(process.env.API_PORT) || 8787;
const WAZE_POLL_MILLISECONDS: number = (Number(process.env.WAZE_POLL_SECONDS) || 60) * 1000;
const PRESENCE_WINDOW_MILLISECONDS: number = 35000; // same as Apps Script: online if polled in the last 35 s

// Sign-in, mirroring apps-script/Auth.gs. The user, the password and the key that signs the tokens come from .env
// (AUTH_USER, AUTH_PASSWORD, AUTH_SECRET); without a user and password nobody can sign in. Without AUTH_SECRET a
// random one is made at every start, which only means tokens stop working after a restart.
const AUTH_USER: string = process.env.AUTH_USER || "";
const AUTH_PASSWORD: string = process.env.AUTH_PASSWORD || "";
// The account of the admin site; without it nobody can enter there.
const ADMIN_USER: string = process.env.ADMIN_USER || "";
const ADMIN_PASSWORD: string = process.env.ADMIN_PASSWORD || "";
// The account the map signs in to Omnia with; the map's own unless .env names another.
const HAS_OMNIA_ACCOUNT: boolean = Boolean(process.env.OMNIA_USER && process.env.OMNIA_PASSWORD);
const OMNIA_USER: string = HAS_OMNIA_ACCOUNT ? process.env.OMNIA_USER! : AUTH_USER;
const OMNIA_PASSWORD: string = HAS_OMNIA_ACCOUNT ? process.env.OMNIA_PASSWORD! : AUTH_PASSWORD;
const AUTH_SECRET: string = process.env.AUTH_SECRET || randomBytes(32).toString("hex");
const AUTH_TOKEN_LIFETIME_MILLISECONDS: number = 12 * 3600 * 1000;
const AUTH_ERROR_TEXT: string = "no autorizado";
const AUTH_MAXIMUM_FAILURES: number = 30;
const AUTH_FAILURE_WINDOW_MILLISECONDS: number = 10 * 60000;
// Failed sign-ins, counted apart for each site.
let authFailureTimes: { failureTime: number; isAdminSite: boolean }[] = [];
if (!AUTH_USER || !AUTH_PASSWORD) console.warn("[auth] AUTH_USER and AUTH_PASSWORD are not set in .env: nobody can sign in.");

// Equal-length digests compared in constant time, so the answer cannot be guessed character by character.
function safeEquals(first: string, second: string): boolean {
  const firstDigest: Buffer = createHmac("sha256", AUTH_SECRET).update(first).digest();
  const secondDigest: Buffer = createHmac("sha256", AUTH_SECRET).update(second).digest();
  return timingSafeEqual(firstDigest, secondDigest);
}

function signTokenPayload(payloadPart: string): string {
  return createHmac("sha256", AUTH_SECRET).update(payloadPart).digest("base64url");
}

// The payload of a token made by handleLogin that is not expired; null for any other.
function readTokenPayload(token: unknown): { expiresAt: number; role?: string } | null {
  const parts: string[] = String(token || "").split(".");
  if (parts.length !== 2 || !safeEquals(parts[1], signTokenPayload(parts[0]))) return null;
  try {
    const payload: { expiresAt: number; role?: string } = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8"));
    return Number(payload.expiresAt) > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

function isTokenValid(token: unknown): boolean {
  return readTokenPayload(token) !== null;
}

const handleAdminRequest = createAdminHandler((token: unknown) => readTokenPayload(token)?.role === "admin");

// POST {"action":"login", userName, password}: answers {token, expiresAt} or {error}. The admin site adds "site":"admin".
async function handleLogin(request: { userName?: unknown; password?: unknown; site?: unknown }): Promise<{ token?: string; expiresAt?: number; error?: string }> {
  const isAdminSite: boolean = request.site === "admin";
  const expectedUser: string = isAdminSite ? ADMIN_USER : AUTH_USER;
  const expectedPassword: string = isAdminSite ? ADMIN_PASSWORD : AUTH_PASSWORD;
  if (!expectedUser || !expectedPassword) return { error: "El ingreso todavía no está configurado en el servidor." };
  const now: number = Date.now();
  authFailureTimes = authFailureTimes.filter(({ failureTime }) => now - failureTime < AUTH_FAILURE_WINDOW_MILLISECONDS);
  if (authFailureTimes.filter((failure) => failure.isAdminSite === isAdminSite).length >= AUTH_MAXIMUM_FAILURES) return { error: "Demasiados intentos fallidos. Esperá unos minutos." };
  // Both are always compared, so a wrong user name takes as long as a wrong password.
  const isUserCorrect: boolean = safeEquals(String(request.userName || "").trim(), expectedUser);
  const isPasswordCorrect: boolean = safeEquals(String(request.password || ""), expectedPassword);
  if (!(isUserCorrect && isPasswordCorrect)) {
    authFailureTimes.push({ failureTime: now, isAdminSite });
    await new Promise((resolveDelay) => setTimeout(resolveDelay, 700));   // slows down guessing
    return { error: "Usuario o contraseña incorrectos." };
  }
  const expiresAt: number = now + AUTH_TOKEN_LIFETIME_MILLISECONDS;
  const payloadPart: string = Buffer.from(JSON.stringify(isAdminSite ? { expiresAt, role: "admin" } : { expiresAt })).toString("base64url");
  return { token: `${payloadPart}.${signTokenPayload(payloadPart)}`, expiresAt };
}

// This stand-in forwards feeds to the real Apps Script, which also needs a token. It signs in there with the same
// user and password and keeps the token until the script refuses it. If the real script has no sign-in yet (an
// older deployment), the requests simply go without a token.
let upstreamToken: string = "";
async function signInToAppsScript(): Promise<void> {
  upstreamToken = "";
  if (!AUTH_USER || !AUTH_PASSWORD) return;
  try {
    const answer: Response = await fetch(APPS_SCRIPT_URL, { method: "POST", headers: { "Content-Type": "text/plain;charset=utf-8" }, body: JSON.stringify({ action: "login", userName: AUTH_USER, password: AUTH_PASSWORD }), redirect: "follow" });
    const parsed: { token?: string; error?: string } = JSON.parse(await answer.text());
    if (parsed.token) upstreamToken = parsed.token;
    else console.warn("[auth] real Apps Script sign-in:", parsed.error);
  } catch (error) {
    console.warn("[auth] real Apps Script sign-in failed:", error instanceof Error ? error.message : error);
  }
}

// Tracked events and controller marks are written to disk; feed copies ("feed:") stay in memory only.
const sharedCache: SharedCache = new SharedCache(resolve(".cache/shared-state.json"), [EVENT_KEY_PREFIX, CONTROLLER_MARKS_KEY]);
const eventTracker: EventTracker = new EventTracker(sharedCache);
const controllerMarkStore: ControllerMarkStore = createControllerMarkStore(sharedCache);
const lastPollByUserName: Map<string, number> = new Map();
let latestWazeBody: Buffer | null = null;

// Fetches one source from the real Apps Script. It answers errors as plain text starting with "ERROR:".
async function fetchFromAppsScript(sourceQuery: string, hasRetried: boolean = false): Promise<Buffer> {
  if (!upstreamToken && !hasRetried) await signInToAppsScript();
  const tokenSuffix: string = upstreamToken ? `&token=${encodeURIComponent(upstreamToken)}` : "";
  const response: Response = await fetch(`${APPS_SCRIPT_URL}?${sourceQuery}${tokenSuffix}`, { redirect: "follow" });
  if (!response.ok) throw new Error(`Apps Script HTTP ${response.status}`);
  const body: Buffer = Buffer.from(await response.arrayBuffer());
  if (!hasRetried && body.subarray(0, 6).toString("utf8") === "ERROR:" && body.toString("utf8").slice(6, 80).trim() === AUTH_ERROR_TEXT) {
    await signInToAppsScript();   // the token expired: sign in again once
    return fetchFromAppsScript(sourceQuery, true);
  }
  if (body.subarray(0, 6).toString("utf8") === "ERROR:") throw new Error(body.toString("utf8").slice(6, 200).trim());
  if (body.length === 0) throw new Error("respuesta vacía");
  return body;
}

// Returns a fresh cached copy, or fetches once; concurrent callers share the same in-flight request.
const inFlightRequests: Map<string, Promise<Buffer>> = new Map();
async function fetchWithSharedCache(cacheKey: string, sourceQuery: string, timeToLiveMilliseconds: number): Promise<Buffer> {
  const cachedBase64: string | undefined = sharedCache.get<string>(cacheKey);
  if (cachedBase64 !== undefined) return Buffer.from(cachedBase64, "base64");
  const pending: Promise<Buffer> | undefined = inFlightRequests.get(cacheKey);
  if (pending) return pending;
  const request: Promise<Buffer> = fetchFromAppsScript(sourceQuery)
    .then((body: Buffer) => {
      sharedCache.set(cacheKey, body.toString("base64"), timeToLiveMilliseconds);
      return body;
    })
    .finally(() => inFlightRequests.delete(cacheKey));
  inFlightRequests.set(cacheKey, request);
  return request;
}

// Once a minute: fetch Waze and update the tracked events, exactly like refreshSharedEventsIfStale in Code.gs.
async function pollWaze(): Promise<void> {
  try {
    const body: Buffer = await fetchFromAppsScript("src=waze");
    const snapshot: WazeSnapshot = parseWazeFeed(JSON.parse(body.toString("utf8")), Date.now());
    latestWazeBody = body;
    eventTracker.applyWazeSnapshot(snapshot);
  } catch (error) {
    console.error("[waze] poll failed:", error instanceof Error ? error.message : error);
  }
}

// Records that a user just polled and lists everyone seen within the presence window.
function recordPresence(userName: string): string[] {
  const now: number = Date.now();
  if (userName) lastPollByUserName.set(userName, now);
  lastPollByUserName.forEach((lastPoll: number, name: string) => {
    if (now - lastPoll > PRESENCE_WINDOW_MILLISECONDS) lastPollByUserName.delete(name);
  });
  return [...lastPollByUserName.keys()].sort();
}

function sendBody(response: ServerResponse, statusCode: number, body: Buffer | string, contentType: string): void {
  response.writeHead(statusCode, { "Content-Type": contentType, "Cache-Control": "no-store" });
  response.end(body);
}

function sendJson(response: ServerResponse, value: unknown): void {
  sendBody(response, 200, JSON.stringify(value), "application/json");
}

// UTE's live outage numbers per urban zone, kept 30 seconds so several local tabs cause one request.
const UTE_URBAN_AFFECTATIONS_URL: string = "https://apps2.ute.com.uy/SioServEcse/api/Ecse/ObtenerAfectacionesUrbanas";
let uteCopy: { body: Buffer; fetchedAt: number } | null = null;
async function fetchUteWithCache(): Promise<Buffer> {
  if (uteCopy && Date.now() - uteCopy.fetchedAt < 30000) return uteCopy.body;
  const upstream: Response = await fetch(UTE_URBAN_AFFECTATIONS_URL);
  if (!upstream.ok) throw new Error(`UTE HTTP ${upstream.status}`);
  const body: Buffer = Buffer.from(await upstream.arrayBuffer());
  uteCopy = { body, fetchedAt: Date.now() };
  return body;
}

// Montevideo is UTC-3 all year; used to pick the cache lifetime for today's travel times.
function montevideoToday(): string {
  return new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
}

// GET requests, mirroring doGet in Code.gs. Errors are answered as "ERROR: …" text like Apps Script does.
async function handleGet(requestUrl: URL, response: ServerResponse): Promise<void> {
  const source: string = requestUrl.searchParams.get("src") || "";
  if (!isTokenValid(requestUrl.searchParams.get("token"))) return sendBody(response, 200, `ERROR: ${AUTH_ERROR_TEXT}`, "text/plain; charset=utf-8");
  try {
    if (source === "state") {
      const userName: string = (requestUrl.searchParams.get("user") || "").trim().slice(0, 40);
      const { marks, history } = controllerMarkStore.read();
      const state: SharedStateResponse = { events: eventTracker.listEvents(), controllerMarks: marks, controllerMarkHistory: history, onlineUserNames: recordPresence(userName), serverTime: Date.now() };
      return sendJson(response, state);
    }
    if (source === "waze") {
      if (!latestWazeBody) await pollWaze();
      if (!latestWazeBody) throw new Error("Waze todavía no respondió");
      return sendBody(response, 200, latestWazeBody, "application/json");
    }
    if (source === "kml") {
      // refresh=1 (every page open) skips the shared copy, like the real Apps Script does.
      if (requestUrl.searchParams.get("refresh") === "1") sharedCache.delete("feed:kml");
      return sendBody(response, 200, await fetchWithSharedCache("feed:kml", "src=kml&refresh=1", 5 * 60000), "application/octet-stream");
    }
    if (source === "bus") return sendBody(response, 200, await fetchWithSharedCache("feed:bus", "src=bus", 8000), "application/json");
    if (source === "tt") {
      const day: string = requestUrl.searchParams.get("day") || montevideoToday();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("bad day, use YYYY-MM-DD");
      const wantsRefresh: boolean = requestUrl.searchParams.get("refresh") === "1";
      const cacheKey: string = `feed:tt:${day}${wantsRefresh ? ":fresh" : ""}`;
      const lifetime: number = day === montevideoToday() ? 60000 : 30 * 60000;
      return sendBody(response, 200, await fetchWithSharedCache(cacheKey, `src=tt&day=${day}${wantsRefresh ? "&refresh=1" : ""}`, lifetime), "application/json");
    }
    // Acyclica sensors (handleSensors in TravelTimes.gs).
    if (source === "sensors") return sendBody(response, 200, await fetchWithSharedCache("feed:sensors", "src=sensors", 60000), "application/json");
    // Reporte de comunicación (handleCommunicationReport in TravelTimes.gs): a fresh answer each minute.
    if (source === "ttreport") {
      const minuteKey: number = Math.floor(Date.now() / 60000);
      const until: string = requestUrl.searchParams.get("until") || "";
      const query: string = /^\d{2}:\d{2}$/.test(until) ? `src=ttreport&until=${until}` : "src=ttreport";
      return sendBody(response, 200, await fetchWithSharedCache(`feed:${query}:${minuteKey}`, query, 60000), "application/json");
    }
    // The day behind the "Reporte de tránsito" document (DayReport.gs).
    if (source === "dayreport") return sendJson(response, readDayReport(eventTracker.listEvents()));
    // The vote for the application's name (NameVote.gs).
    if (source === "namevote") return sendJson(response, readNameVote());
    // The history of the travel times saved in "Configuración" (TravelTimesHistory.gs).
    if (source === "tthistory") return sendBody(response, 200, readTravelTimesHistory(), "application/json");
    // Acyclica route diagnostics (see listAcyclicaRoutes and probeAcyclicaRoutes in Code.gs): passed straight through.
    if (source === "ttroutes" || source === "ttprobe") {
      const forwardedParameters: URLSearchParams = new URLSearchParams(requestUrl.searchParams);
      forwardedParameters.delete("token");   // the client's token is for this server; fetchFromAppsScript adds its own
      const forwardedQuery: string = forwardedParameters.toString();
      return sendBody(response, 200, await fetchWithSharedCache(`feed:${forwardedQuery}`, forwardedQuery, 10 * 60000), "application/json");
    }
    // Traffic-light reports (handleTrafficLights in TrafficLights.gs), read-only from the real Apps Script. Marking a
    // report solved (POST "trafficLightMark") is not forwarded, so local testing never changes the shared marks.
    if (source === "semaforos") return sendBody(response, 200, await fetchWithSharedCache("feed:semaforos", "src=semaforos", 20000), "application/json");
    // Antel / UTE service numbers of the controllers (handleServiceNumbers in ServiceNumbers.gs), read from the real Apps Script.
    if (source === "servicenumbers") return sendBody(response, 200, await fetchWithSharedCache("feed:servicenumbers", "src=servicenumbers", 10 * 60000), "application/json");
    // UTE power outages per urban zone (src/ute/useUteOutages.ts). Read straight from UTE here, so it works locally
    // before the Apps Script version with ?src=ute is published.
    if (source === "ute") return sendBody(response, 200, await fetchUteWithCache(), "application/json");
    sendBody(response, 200, "unknown source", "text/plain");
  } catch (error) {
    sendBody(response, 200, "ERROR: " + (error instanceof Error ? error.message : String(error)), "text/plain; charset=utf-8");
  }
}

// POST requests, mirroring doPost in Code.gs: a review click or an "opened" notice arrives as JSON in a text/plain body.
async function handlePost(request: IncomingMessage, response: ServerResponse): Promise<void> {
  let rawBody: string = "";
  for await (const chunk of request) rawBody += chunk;
  let reviewRequest: ReviewRequest | ViewRequest | CommentRequest | RelocateRequest | SolveRequest | ChangeKindRequest | PostedRequest;
  try {
    const parsedBody: { action?: string; token?: string; userName?: unknown; password?: unknown } = JSON.parse(rawBody);
    // The one call that needs no token: it is how the page gets one.
    if (parsedBody.action === "login") return sendJson(response, await handleLogin(parsedBody));
    if (!isTokenValid(parsedBody.token)) return sendJson(response, { error: AUTH_ERROR_TEXT } satisfies ReviewResponse);
    const adminAnswer: unknown = handleAdminRequest(parsedBody);
    if (adminAnswer !== undefined) return sendJson(response, adminAnswer);
    if (parsedBody.action === "omniaLogin") return sendJson(response, { userName: OMNIA_USER, password: OMNIA_PASSWORD });
    const controllerMarkAnswer: unknown = controllerMarkStore.handleRequest(parsedBody);
    if (controllerMarkAnswer !== undefined) return sendJson(response, controllerMarkAnswer);
    const ottoAccountAnswer: unknown = handleOttoAccountRequest(parsedBody);
    if (ottoAccountAnswer !== undefined) return sendJson(response, ottoAccountAnswer);
    const dayReportAnswer: unknown = handleDayReportRequest(parsedBody);
    if (dayReportAnswer !== undefined) return sendJson(response, dayReportAnswer);
    const nameVoteAnswer: unknown = handleNameVoteRequest(parsedBody);
    if (nameVoteAnswer !== undefined) return sendJson(response, nameVoteAnswer);
    const historyAnswer: unknown = handleTravelTimesHistoryRequest(parsedBody);
    if (historyAnswer !== undefined) return sendJson(response, historyAnswer);
    const recordingAnswer: unknown = handleRecordingRequest(parsedBody);
    if (recordingAnswer !== undefined) return sendJson(response, recordingAnswer);
    reviewRequest = parsedBody as ReviewRequest | ViewRequest | CommentRequest | RelocateRequest | SolveRequest | ChangeKindRequest | PostedRequest;
  } catch {
    return sendJson(response, { error: "invalid JSON" } satisfies ReviewResponse);
  }
  if (reviewRequest.action !== "review" && reviewRequest.action !== "view" && reviewRequest.action !== "comment" && reviewRequest.action !== "relocate" && reviewRequest.action !== "solve" && reviewRequest.action !== "changeKind" && reviewRequest.action !== "posted") return sendJson(response, { error: "unknown action" } satisfies ReviewResponse);
  const reviewerName: string = String(reviewRequest.userName || "").trim().slice(0, 40);
  if (!reviewerName) return sendJson(response, { error: "Ingresá tu nombre antes de marcar un evento." } satisfies ReviewResponse);
  if (reviewRequest.action === "solve") {
    const solvedEvents: TrackedEvent[] | null = eventTracker.setSolved(reviewRequest.eventIdentifiers, reviewRequest.isSolved, reviewerName);
    return sendJson(response, (solvedEvents ? { events: solvedEvents, serverTime: Date.now() } : { error: "Ese evento ya terminó en Waze." }) satisfies ReviewResponse);
  }
  if (reviewRequest.action === "posted") {
    const postedEvents: TrackedEvent[] | null = eventTracker.setPosted(reviewRequest.eventIdentifiers, reviewerName);
    return sendJson(response, (postedEvents ? { events: postedEvents, serverTime: Date.now() } : { error: "Ese evento ya terminó en Waze." }) satisfies ReviewResponse);
  }
  if (reviewRequest.action === "changeKind") {
    if (reviewRequest.kind !== "accident" && reviewRequest.kind !== "stopped") return sendJson(response, { error: "Tipo de incidente inválido." } satisfies ReviewResponse);
    const changedEvents: TrackedEvent[] | null = eventTracker.setKind(reviewRequest.eventIdentifiers, reviewRequest.kind, reviewerName);
    return sendJson(response, (changedEvents ? { events: changedEvents, serverTime: Date.now() } : { error: "Ese evento ya terminó en Waze." }) satisfies ReviewResponse);
  }
  const eventIdentifier: string = String(reviewRequest.eventIdentifier);
  let events: TrackedEvent[] | null;
  if (reviewRequest.action === "view") {
    events = eventTracker.addViewer(eventIdentifier, reviewerName);
  } else if (reviewRequest.action === "relocate") {
    const [latitude, longitude] = reviewRequest.coordinates ?? [NaN, NaN];
    const isValidPoint: boolean = Number.isFinite(latitude) && Number.isFinite(longitude);
    if (reviewRequest.coordinates && !isValidPoint) return sendJson(response, { error: "Punto inválido." } satisfies ReviewResponse);
    events = eventTracker.setValidatedLocation(eventIdentifier, isValidPoint ? [latitude, longitude] : null, reviewerName);
  } else if (reviewRequest.action === "comment") {
    const text: string = String(reviewRequest.text || "").trim().slice(0, 200);
    if (!text) return sendJson(response, { error: "El comentario está vacío." } satisfies ReviewResponse);
    events = eventTracker.addComment(eventIdentifier, reviewerName, text);
  } else {
    const status = reviewRequest.status === "confirmed" || reviewRequest.status === "not_found" ? reviewRequest.status : null;
    events = eventTracker.setReview(eventIdentifier, status, reviewerName);
  }
  sendJson(response, (events ? { events, serverTime: Date.now() } : { error: "Ese evento ya no está en el historial." }) satisfies ReviewResponse);
}

const httpServer = createServer((request: IncomingMessage, response: ServerResponse) => {
  const requestUrl: URL = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  if (requestUrl.pathname !== "/api/gas") return sendBody(response, 404, "Local Apps Script stand-in. Open http://localhost:5173 for the map.", "text/plain");
  if (request.method === "POST") return void handlePost(request, response);
  void handleGet(requestUrl, response);
});

// Timers: Waze polling, expiry of old entries, and the snapshot written to disk.
void pollWaze();
setInterval(() => void pollWaze(), WAZE_POLL_MILLISECONDS);
setInterval(() => sharedCache.pruneExpired(), 60000);
setInterval(() => void sharedCache.saveSnapshot().catch((error: unknown) => console.error("[cache] save failed:", error)), 5000);

// Save the shared state on Ctrl+C or a restart so reviews survive.
function shutDown(): void {
  try {
    sharedCache.saveSnapshotNow();
  } finally {
    process.exit(0);
  }
}
process.on("SIGINT", shutDown);
process.on("SIGTERM", shutDown);

httpServer.listen(PORT, () => {
  console.log(`[server] local Apps Script stand-in on http://localhost:${PORT}/api/gas`);
});
