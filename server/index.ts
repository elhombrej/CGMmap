// The CGM map server. One long-running Node process that:
//   1. polls Waze once a minute for everybody and pushes the parsed feed to all browsers over a WebSocket,
//   2. keeps the shared accident / stopped-vehicle list with reviews in SharedCache (24 hours, no database),
//   3. proxies My Maps (KML), live buses and travel times from the Apps Script backend with short shared caches,
//   4. in production, serves the built React app from dist/.
//
// In development `npm run dev` starts this file next to Vite; Vite forwards /api and /ws here (vite.config.ts).

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { WebSocketServer, WebSocket, type RawData } from "ws";

import { parseWazeFeed } from "../shared/wazeParser.js";
import type { ClientMessage, ServerMessage, TrackedEvent, WazeSnapshot } from "../shared/types.js";
import { SharedCache } from "./sharedCache.js";
import { EventTracker, EVENT_KEY_PREFIX } from "./eventTracker.js";

// Optional .env file with API_PORT, APPS_SCRIPT_URL and WAZE_POLL_SECONDS (see .env.example).
try {
  process.loadEnvFile(".env");
} catch {
  // No .env file: the defaults below are used.
}

const DEFAULT_APPS_SCRIPT_URL: string =
  "https://script.google.com/macros/s/AKfycby3aQe_cgGg_FW6R0NpP5Lf-y9cFFsrs9sGrQZC-koSa0w9U3Bme3osiyXZORSZiGqH/exec";
const APPS_SCRIPT_URL: string = process.env.APPS_SCRIPT_URL || DEFAULT_APPS_SCRIPT_URL;
// API_PORT rather than PORT, because dev tools often set PORT for the web server itself.
const PORT: number = Number(process.env.API_PORT) || 8787;
const WAZE_POLL_MILLISECONDS: number = (Number(process.env.WAZE_POLL_SECONDS) || 60) * 1000;
const IS_PRODUCTION: boolean = process.env.NODE_ENV === "production";
const STATIC_DIRECTORY: string = resolve("dist");

// Shared cache: tracked events are written to disk; feed copies ("feed:") stay in memory only.
const sharedCache: SharedCache = new SharedCache(resolve(".cache/shared-state.json"), [EVENT_KEY_PREFIX]);
const eventTracker: EventTracker = new EventTracker(sharedCache);
let latestWazeSnapshot: WazeSnapshot | null = null;

// ---------------------------------------------------------------------------------------------
// Upstream: the Apps Script web app holds every secret (Waze token, Montevideo and Acyclica keys).
// ---------------------------------------------------------------------------------------------

// Fetches one source from Apps Script as raw bytes. Apps Script answers errors as plain text starting with "ERROR:".
async function fetchFromAppsScript(sourceQuery: string): Promise<Buffer> {
  const response: Response = await fetch(`${APPS_SCRIPT_URL}?${sourceQuery}`, { redirect: "follow" });
  if (!response.ok) throw new Error(`Apps Script HTTP ${response.status}`);
  const body: Buffer = Buffer.from(await response.arrayBuffer());
  const startOfBody: string = body.subarray(0, 6).toString("utf8");
  if (startOfBody === "ERROR:") throw new Error(body.toString("utf8").slice(0, 200));
  if (body.length === 0) throw new Error("respuesta vacía");
  return body;
}

// Returns a cached copy when it is fresh, otherwise fetches once. Concurrent callers share the same
// in-flight request, so ten users opening the map at once still cause one upstream call.
const inFlightRequests: Map<string, Promise<Buffer>> = new Map();
async function fetchWithSharedCache(cacheKey: string, sourceQuery: string, timeToLiveMilliseconds: number, forceRefresh: boolean = false): Promise<Buffer> {
  if (!forceRefresh) {
    const cachedBase64: string | undefined = sharedCache.get<string>(cacheKey);
    if (cachedBase64 !== undefined) return Buffer.from(cachedBase64, "base64");
  }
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

// ---------------------------------------------------------------------------------------------
// WebSocket: every browser connects to /ws, says its name, and receives live updates.
// ---------------------------------------------------------------------------------------------

const userNamesBySocket: Map<WebSocket, string> = new Map();

function sendMessage(socket: WebSocket, message: ServerMessage): void {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(message));
}

function broadcastMessage(message: ServerMessage): void {
  const serialized: string = JSON.stringify(message);
  userNamesBySocket.forEach((_userName: string, socket: WebSocket) => {
    if (socket.readyState === WebSocket.OPEN) socket.send(serialized);
  });
}

// Distinct names of everybody connected right now, shown in the alerts drawer.
function listOnlineUserNames(): string[] {
  return [...new Set([...userNamesBySocket.values()].filter(Boolean))].sort();
}

function broadcastPresence(): void {
  broadcastMessage({ type: "presence", onlineUserNames: listOnlineUserNames() });
}

// Handles one message from a browser: the greeting with the user's name, or a review click.
function handleClientMessage(socket: WebSocket, rawData: RawData): void {
  let message: ClientMessage;
  try {
    message = JSON.parse(rawData.toString()) as ClientMessage;
  } catch {
    return;
  }
  if (message.type === "hello") {
    userNamesBySocket.set(socket, String(message.userName || "").trim().slice(0, 40));
    broadcastPresence();
    return;
  }
  if (message.type === "review") {
    const reviewerName: string = userNamesBySocket.get(socket) || "";
    if (!reviewerName) return sendMessage(socket, { type: "error", message: "Ingresá tu nombre antes de marcar un evento." });
    const status = message.status === "confirmed" || message.status === "not_found" ? message.status : null;
    const events: TrackedEvent[] | null = eventTracker.setReview(String(message.eventIdentifier), status, reviewerName);
    if (!events) return sendMessage(socket, { type: "error", message: "Ese evento ya no está en el historial." });
    broadcastMessage({ type: "events", events, newEventIdentifiers: [] });
  }
}

// ---------------------------------------------------------------------------------------------
// Waze poller: one request per minute no matter how many users are connected.
// ---------------------------------------------------------------------------------------------

async function pollWaze(): Promise<void> {
  try {
    const body: Buffer = await fetchFromAppsScript("src=waze");
    const snapshot: WazeSnapshot = parseWazeFeed(JSON.parse(body.toString("utf8")), Date.now());
    latestWazeSnapshot = snapshot;
    const update = eventTracker.applyWazeSnapshot(snapshot);
    broadcastMessage({ type: "waze", waze: snapshot });
    broadcastMessage({ type: "events", events: update.events, newEventIdentifiers: update.newEventIdentifiers });
  } catch (error) {
    const errorMessage: string = error instanceof Error ? error.message : String(error);
    console.error("[waze] poll failed:", errorMessage);
    // Keep the last good alerts on screen and only report the problem.
    const failedSnapshot: WazeSnapshot = latestWazeSnapshot
      ? { ...latestWazeSnapshot, errorMessage }
      : { fetchedAt: Date.now(), alerts: [], lines: [], errorMessage };
    broadcastMessage({ type: "waze", waze: failedSnapshot });
  }
}

// ---------------------------------------------------------------------------------------------
// HTTP: small JSON/text API plus static files in production.
// ---------------------------------------------------------------------------------------------

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
  ".woff2": "font/woff2",
};

function sendBody(response: ServerResponse, statusCode: number, body: Buffer | string, contentType: string): void {
  response.writeHead(statusCode, { "Content-Type": contentType, "Cache-Control": "no-store" });
  response.end(body);
}

function sendError(response: ServerResponse, error: unknown): void {
  sendBody(response, 502, error instanceof Error ? error.message : String(error), "text/plain; charset=utf-8");
}

// Montevideo is UTC-3 all year; used to pick the cache lifetime for today's travel times.
function montevideoToday(): string {
  return new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10);
}

async function handleApiRequest(requestUrl: URL, response: ServerResponse): Promise<void> {
  const route: string = requestUrl.pathname;
  try {
    if (route === "/api/health") {
      return sendBody(response, 200, JSON.stringify({ ok: true, onlineUsers: listOnlineUserNames().length, trackedEvents: eventTracker.listEvents().length }), "application/json");
    }
    if (route === "/api/kml") {
      // My Maps changes rarely; five minutes keeps it fresh enough for a page that loads it on open.
      return sendBody(response, 200, await fetchWithSharedCache("feed:kml", "src=kml", 5 * 60000), "application/octet-stream");
    }
    if (route === "/api/bus") {
      // Shorter than the 10 s page polling, so every poll sees new positions but users share each upstream call.
      return sendBody(response, 200, await fetchWithSharedCache("feed:bus", "src=bus", 8000), "application/json");
    }
    if (route === "/api/tt") {
      const day: string = requestUrl.searchParams.get("day") || montevideoToday();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return sendBody(response, 400, "bad day, use YYYY-MM-DD", "text/plain");
      const wantsRefresh: boolean = requestUrl.searchParams.get("refresh") === "1";
      const isToday: boolean = day === montevideoToday();
      const body: Buffer = await fetchWithSharedCache(`feed:tt:${day}${wantsRefresh ? ":fresh" : ""}`, `src=tt&day=${day}${wantsRefresh ? "&refresh=1" : ""}`, isToday ? 60000 : 30 * 60000);
      return sendBody(response, 200, body, "application/json");
    }
    sendBody(response, 404, "not found", "text/plain");
  } catch (error) {
    sendError(response, error);
  }
}

// Serves a file from dist/, falling back to index.html so client-side routes still load.
async function serveStaticFile(requestUrl: URL, response: ServerResponse): Promise<void> {
  const safePath: string = normalize(decodeURIComponent(requestUrl.pathname)).replace(/^(\.\.[/\\])+/, "");
  let filePath: string = join(STATIC_DIRECTORY, safePath);
  if (!filePath.startsWith(STATIC_DIRECTORY)) return sendBody(response, 403, "forbidden", "text/plain");
  try {
    if ((await stat(filePath)).isDirectory()) filePath = join(filePath, "index.html");
  } catch {
    filePath = join(STATIC_DIRECTORY, "index.html");
  }
  try {
    sendBody(response, 200, await readFile(filePath), CONTENT_TYPES[extname(filePath)] || "application/octet-stream");
  } catch {
    sendBody(response, 404, "Run `npm run build` first, or use `npm run dev`.", "text/plain");
  }
}

const httpServer = createServer((request: IncomingMessage, response: ServerResponse) => {
  const requestUrl: URL = new URL(request.url || "/", `http://${request.headers.host || "localhost"}`);
  if (requestUrl.pathname.startsWith("/api/")) return void handleApiRequest(requestUrl, response);
  if (IS_PRODUCTION) return void serveStaticFile(requestUrl, response);
  sendBody(response, 200, "API server. Open the Vite dev server (http://localhost:5173) for the map.", "text/plain");
});

const webSocketServer: WebSocketServer = new WebSocketServer({ server: httpServer, path: "/ws" });
webSocketServer.on("connection", (socket: WebSocket) => {
  userNamesBySocket.set(socket, "");
  sendMessage(socket, { type: "snapshot", waze: latestWazeSnapshot, events: eventTracker.listEvents(), onlineUserNames: listOnlineUserNames() });
  socket.on("message", (rawData: RawData) => handleClientMessage(socket, rawData));
  socket.on("close", () => {
    userNamesBySocket.delete(socket);
    broadcastPresence();
  });
});

// Timers: Waze polling, expiry of old cache entries, and the snapshot written to disk.
void pollWaze();
setInterval(() => void pollWaze(), WAZE_POLL_MILLISECONDS);
setInterval(() => {
  const countBefore: number = eventTracker.listEvents().length;
  sharedCache.pruneExpired();
  // Events that just passed the 24-hour mark disappear from everyone's history.
  if (eventTracker.listEvents().length !== countBefore) broadcastMessage({ type: "events", events: eventTracker.listEvents(), newEventIdentifiers: [] });
}, 60000);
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
  console.log(`[server] listening on http://localhost:${PORT} (${IS_PRODUCTION ? "production, serving dist/" : "development API"})`);
});
