// Google Apps Script web app: free backend for the map.
// Secrets live in Script Properties (Project Settings > Script Properties), never in code:
//   WAZE_URL, KML_URL                      - the two feed URLs
//   MVD_CLIENT_ID, MVD_CLIENT_SECRET       - Intendencia de Montevideo API credentials (live buses)
//   MVD_TOKEN_URL, BUS_API_URL             - optional overrides of the two Montevideo endpoints
//   ACYCLICA_API_KEY                       - Acyclica API token (travel times); ACYCLICA_BASE optional (default https://go.acyclica.com)
// Usage from the page: <web app url>?src=waze | kml | bus | tt&day=YYYY-MM-DD[&refresh=1]
//                     <web app url>?src=state&user=Name   shared accidents / stopped vehicles with reviews (24 h)
//                     POST <web app url> {"action":"review","eventIdentifier":"…","status":"confirmed"|"not_found"|null,"userName":"…"}
//                     POST <web app url> {"action":"view","eventIdentifier":"…","userName":"…"}   someone opened the event
// Each feed is cached for a few seconds so any number of viewers causes few upstream calls.

const CHUNK_SIZE = 90000;   // CacheService limits a value to 100 KB, so long feeds are split.
const CACHE_SECONDS = { waze: 55, kml: 55, bus: 8 };   // shorter than the 10 s page polling, so every poll sees fresh data
const DEFAULT_MVD_TOKEN_URL = "https://mvdapi-auth.montevideo.gub.uy/token";
const DEFAULT_BUS_API_URL = "https://api.montevideo.gub.uy/api/transportepublico/buses";

function doGet(event) {
  const sourceName = event.parameter.src;
  if (sourceName === "tt") {   // travel-time table: own cache rules, own parameters
    try { return textOutput(handleTravelTimes(event)); } catch (error) { return textOutput("ERROR: " + error.message); }
  }
  if (sourceName === "state") {   // shared review state for the React map (see "Shared events" below)
    try { return jsonOutput(handleSharedState(event)); } catch (error) { return jsonOutput({ error: error.message }); }
  }
  if (!CACHE_SECONDS[sourceName]) return textOutput("unknown source");
  try {
    return textOutput(readFeed(sourceName, true));
  } catch (error) {
    return textOutput("ERROR: " + error.message);   // plain text so the page can show it
  }
}

// ---- One download at a time ------------------------------------------------
// The Waze feed sometimes hangs for a minute or more, and UrlFetchApp has no timeout. Without care every
// poll that finds the cache expired starts its own download, the hung downloads pile up, and Apps Script's
// limit on simultaneous runs then delays everything else (My Maps, reviews). So:
//   - only one request downloads a feed at a time (a short "<source>_fetching" marker in the cache);
//   - every other request gets the last good copy ("<source>_last", kept longer) right away;
//   - if a download fails and a last good copy exists, that copy is served instead of an error.
// `allowStale` false (the shared-events refresh) returns null instead of an old copy, so events are only
// ever compared against a fresh feed.
const STALE_COPY_SECONDS = { waze: 1800, kml: 21600, bus: 60 };
const FETCH_MARKER_SECONDS = 120;

function readFeed(sourceName, allowStale) {
  const fresh = readCache(sourceName);
  if (fresh !== null) return fresh;
  const cache = CacheService.getScriptCache();
  const markerKey = sourceName + "_fetching";
  const lastGood = allowStale ? readCache(sourceName + "_last") : null;
  if (cache.get(markerKey)) {
    if (!allowStale) return null;               // someone else is downloading: skip this refresh
    if (lastGood !== null) return lastGood;     // serve the previous copy instead of waiting
  }
  cache.put(markerKey, "1", FETCH_MARKER_SECONDS);
  let body;
  try {
    body = sourceName === "bus" ? fetchBuses() : fetchPlainFeed(sourceName);
  } catch (error) {
    if (lastGood !== null) return lastGood;
    throw error;
  } finally {
    cache.remove(markerKey);
  }
  writeCache(sourceName, body, CACHE_SECONDS[sourceName]);
  writeCache(sourceName + "_last", body, STALE_COPY_SECONDS[sourceName]);
  return body;
}

function textOutput(text) {
  return ContentService.createTextOutput(text).setMimeType(ContentService.MimeType.TEXT);
}

// ---- Waze and My Maps ------------------------------------------------------
function fetchPlainFeed(sourceName) {
  const targetUrl = PropertiesService.getScriptProperties().getProperty(sourceName === "waze" ? "WAZE_URL" : "KML_URL");
  if (!targetUrl) throw new Error("script property not set for " + sourceName);
  const upstream = UrlFetchApp.fetch(targetUrl, { muteHttpExceptions: true, followRedirects: true });
  if (upstream.getResponseCode() !== 200) throw new Error("upstream HTTP " + upstream.getResponseCode());
  return upstream.getContentText();
}

// ---- Montevideo live buses (OAuth2 client credentials) ----------------------
function getMontevideoToken(forceRefresh) {
  const cache = CacheService.getScriptCache();
  if (!forceRefresh) { const cached = cache.get("mvd_token"); if (cached) return cached; }
  const properties = PropertiesService.getScriptProperties();
  const clientId = properties.getProperty("MVD_CLIENT_ID"), clientSecret = properties.getProperty("MVD_CLIENT_SECRET");
  if (!clientId || !clientSecret) throw new Error("MVD_CLIENT_ID / MVD_CLIENT_SECRET not set");
  const tokenUrl = properties.getProperty("MVD_TOKEN_URL") || DEFAULT_MVD_TOKEN_URL;

  // First try HTTP Basic credentials; if rejected, try credentials in the form body.
  let response = UrlFetchApp.fetch(tokenUrl, { method: "post", muteHttpExceptions: true,
    headers: { Authorization: "Basic " + Utilities.base64Encode(clientId + ":" + clientSecret) },
    payload: { grant_type: "client_credentials" } });
  if (response.getResponseCode() !== 200) {
    response = UrlFetchApp.fetch(tokenUrl, { method: "post", muteHttpExceptions: true,
      payload: { grant_type: "client_credentials", client_id: clientId, client_secret: clientSecret } });
  }
  if (response.getResponseCode() !== 200) throw new Error("token HTTP " + response.getResponseCode() + " " + response.getContentText().slice(0, 120));
  const token = JSON.parse(response.getContentText());
  if (!token.access_token) throw new Error("token response without access_token");
  const lifetime = Math.max(60, Math.min(21000, (Number(token.expires_in) || 3600) - 120));
  cache.put("mvd_token", token.access_token, lifetime);
  return token.access_token;
}

function fetchBuses() {
  const busUrl = PropertiesService.getScriptProperties().getProperty("BUS_API_URL") || DEFAULT_BUS_API_URL;
  const request = (token) => UrlFetchApp.fetch(busUrl, { muteHttpExceptions: true, headers: { Authorization: "Bearer " + token, Accept: "application/json" } });
  let response = request(getMontevideoToken(false));
  if (response.getResponseCode() === 401) response = request(getMontevideoToken(true));   // token expired early
  if (response.getResponseCode() !== 200) throw new Error("buses HTTP " + response.getResponseCode() + " " + response.getContentText().slice(0, 120));
  return response.getContentText();
}

// ---- Cache helpers (chunked) -------------------------------------------------
function readCache(key) {
  const cache = CacheService.getScriptCache();
  const chunkCount = Number(cache.get(key + ":n"));
  if (!chunkCount) return null;
  const keys = [];
  for (let index = 0; index < chunkCount; index++) keys.push(key + ":" + index);
  const chunks = cache.getAll(keys);
  let body = "";
  for (const chunkKey of keys) {
    if (chunks[chunkKey] === undefined) return null;   // a chunk expired: refetch
    body += chunks[chunkKey];
  }
  return body;
}

function writeCache(key, body, seconds) {
  const entries = {};
  let chunkCount = 0;
  for (let start = 0; start < body.length; start += CHUNK_SIZE) {
    entries[key + ":" + chunkCount++] = body.substring(start, start + CHUNK_SIZE);
  }
  entries[key + ":n"] = String(chunkCount);
  try { CacheService.getScriptCache().putAll(entries, seconds); } catch (error) { /* too big: skip caching */ }
}

// ---- Acyclica travel times: one value per route per 15 minutes, for one local day -------------------
// The route names in Acyclica start with "VMS <code> ..."; the 14 codes below become the table columns.
const TT_ROUTE_CODES = ["2.1a", "2.1b", "2.2a", "2.2b", "4.1a", "4.1b", "4.2a", "4.2b", "5.1", "5.2a", "5.2b", "6.1", "6.2", "6.3"];
const TT_OFFSET_MINUTES = -180;              // Montevideo: UTC-3, no daylight saving
const TT_SLOT_MS = 15 * 60000;
const TT_HOLD_MS = 60 * 60000;               // a reading is carried forward at most one hour
const DEFAULT_ACYCLICA_BASE = "https://go.acyclica.com";

function localToday() { return new Date(Date.now() + TT_OFFSET_MINUTES * 60000).toISOString().slice(0, 10); }

function handleTravelTimes(event) {
  const day = event.parameter.day || localToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("bad day, use YYYY-MM-DD");
  const cacheKey = "tt:" + day;
  const cached = readCache(cacheKey);
  if (cached) {
    const age = Date.now() - JSON.parse(cached).generatedAt;
    if (event.parameter.refresh !== "1" || age < 60000) return cached;   // refresh is honoured at most once a minute
  }
  const text = JSON.stringify(buildTravelTimes(day));
  writeCache(cacheKey, text, day === localToday() ? 240 : 1800);
  return text;
}

function acyclicaSettings() {
  const properties = PropertiesService.getScriptProperties();
  const token = properties.getProperty("ACYCLICA_API_KEY");
  if (!token) throw new Error("ACYCLICA_API_KEY not set in Script Properties");
  return { base: properties.getProperty("ACYCLICA_BASE") || DEFAULT_ACYCLICA_BASE, headers: { Authorization: "Token " + token } };
}

// code -> { id, name }, found by name in the route inventory (cached 6 hours)
function getAcyclicaRoutes(settings) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("acy_routes");
  if (cached) return JSON.parse(cached);
  const response = UrlFetchApp.fetch(settings.base + "/datastream/route/inventory/json", { headers: settings.headers, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("route inventory HTTP " + response.getResponseCode());
  const normalize = (text) => String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const inventory = JSON.parse(response.getContentText());
  const found = {};
  TT_ROUTE_CODES.forEach((code) => {
    const pattern = new RegExp("(^|\\s)vms\\s*" + code.replace(".", "\\.") + "(\\s|$)");
    const match = inventory.find((route) => pattern.test(normalize(route.name)));
    if (match) found[code] = { id: match.id, name: match.name };
  });
  cache.put("acy_routes", JSON.stringify(found), 21600);
  return found;
}

function buildTravelTimes(day) {
  const settings = acyclicaSettings();
  const routes = getAcyclicaRoutes(settings);
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const dayStartMs = Date.UTC(year, month - 1, dayOfMonth) - TT_OFFSET_MINUTES * 60000;
  const startSeconds = dayStartMs / 1000, endSeconds = startSeconds + 86399;   // the API allows at most one day per call
  const slotCount = 96;
  const available = TT_ROUTE_CODES.filter((code) => routes[code]);
  const responses = UrlFetchApp.fetchAll(available.map((code) => ({
    url: `${settings.base}/datastream/route/csv/time/${routes[code].id}/${startSeconds}/${endSeconds}`, headers: settings.headers, muteHttpExceptions: true })));
  const byCode = {};
  available.forEach((code, index) => {
    const response = responses[index];
    byCode[code] = response.getResponseCode() === 200
      ? { values: slotAverages(parseStrengthCsv(response.getContentText()), dayStartMs, slotCount) }
      : { error: "HTTP " + response.getResponseCode() };
  });
  const columns = TT_ROUTE_CODES.map((code) => {
    const route = routes[code];
    if (!route) return { code, name: "", values: new Array(slotCount).fill(null), error: "route not found in Acyclica" };
    return { code, id: route.id, name: route.name, ...byCode[code], values: byCode[code].values || new Array(slotCount).fill(null) };
  });
  return { day, generatedAt: Date.now(), slotMinutes: 15, offsetMinutes: TT_OFFSET_MINUTES, columns };
}

// CSV "Timestamp,Strengths,..." (elapsed times in ms) -> [[timestampMs, strengthMs], ...] sorted by time
function parseStrengthCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const header = lines.shift().split(",");
  const timeIndex = header.indexOf("Timestamp"), strengthIndex = header.indexOf("Strengths");
  const points = [];
  lines.forEach((line) => {
    const cells = line.split(",");
    const time = Number(cells[timeIndex]), value = Number(cells[strengthIndex]);
    if (isFinite(time) && isFinite(value) && value > 0) points.push([time, value]);
  });
  return points.sort((a, b) => a[0] - b[0]);
}

// Time-weighted mean per 15-minute slot: each reading holds until the next one (matches the Acyclica screen,
// e.g. 17:45 -> 17:40 for VMS 2.1a on 2026-11-20). Slots without any usable reading stay null.
function slotAverages(points, dayStartMs, slotCount) {
  const result = new Array(slotCount).fill(null);
  let index = 0, currentValue = null, lastTime = null;
  for (let slot = 0; slot < slotCount; slot++) {
    const slotStart = dayStartMs + slot * TT_SLOT_MS, slotEnd = slotStart + TT_SLOT_MS;
    let cursor = slotStart, weighted = 0, covered = 0;
    const cover = (until) => {
      if (currentValue === null) return;
      const stop = Math.min(until, lastTime + TT_HOLD_MS);
      if (stop > cursor) { weighted += currentValue * (stop - cursor); covered += stop - cursor; }
    };
    while (index < points.length && points[index][0] < slotEnd) {
      const time = points[index][0];
      if (time > cursor) { cover(time); cursor = time; }
      currentValue = points[index][1]; lastTime = time; index++;
    }
    cover(slotEnd);
    result[slot] = covered > 0 ? weighted / covered : null;
  }
  return result;
}

// ---- Shared events: accidents and stopped vehicles with "Visto" / "No ubicable" reviews -------------------
// The React map (src/hooks/useSharedState.ts) polls ?src=state every 10 s and sends reviews with doPost.
// Every operator sees the same list: each event is kept for 24 hours after it was last seen in the Waze feed.
//
// Storage, no database:
//   Script Properties hold one entry per event ("ev:<id>") so the list survives for the whole 24 hours.
//   CacheService holds a copy of the whole list ("ev_list") so the 10-second polls do not use the daily
//   Properties read quota; the copy is rewritten after every change and rebuilt from Properties if it expires.
// The event list is refreshed from Waze at most once a minute, by whichever poll arrives first after that.
// Optional: add a time-driven trigger for refreshSharedEventsTrigger (every minute) to keep the history
// complete even while nobody has the map open.

const EVENT_PROPERTY_PREFIX = "ev:";
const EVENT_LIST_CACHE_KEY = "ev_list";
const EVENT_TRACKED_AT_CACHE_KEY = "ev_tracked_at";
const PRESENCE_CACHE_KEY = "presence";
const EVENT_RETENTION_MS = 24 * 60 * 60 * 1000;
const EVENT_REFRESH_MS = 55 * 1000;
const PRESENCE_WINDOW_MS = 35 * 1000;   // a user counts as online if they polled in the last 35 s
const STOPPED_VEHICLE_SUBTYPES = ["HAZARD_ON_ROAD_CAR_STOPPED", "HAZARD_ON_SHOULDER_CAR_STOPPED"];
const PRIORITY_LABELS = {
  ACCIDENT_MAJOR: "Accidente grave", ACCIDENT_MINOR: "Accidente leve",
  HAZARD_ON_ROAD_CAR_STOPPED: "Vehículo detenido", HAZARD_ON_SHOULDER_CAR_STOPPED: "Vehículo detenido en banquina"
};
const PRIORITY_COLORS = { accident: "#e5252f", stopped: "#ea580c" };

function jsonOutput(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}

// GET ?src=state&user=Name -> { events, onlineUserNames, serverTime }
function handleSharedState(event) {
  // A failed Waze download must not hide the stored events and reviews: they are answered anyway.
  try { refreshSharedEventsIfStale(); } catch (error) { console.warn("event refresh failed: " + error.message); }
  const userName = String(event.parameter.user || "").trim().slice(0, 40);
  return { events: readSharedEvents(), onlineUserNames: recordPresence(userName), serverTime: Date.now() };
}

// POST {"action":"review", ...} stores a "Visto" / "No ubicable" decision.
// POST {"action":"view", ...} records that someone opened the event's popup (light blue ring on the map,
// and the "Abierto por" list in the popup). Each name is kept once, with the time it first opened the event.
// The page sends both as text/plain so the browser makes no CORS preflight.
const MAXIMUM_VIEWERS_PER_EVENT = 30;

function doPost(event) {
  try {
    const request = JSON.parse((event.postData && event.postData.contents) || "{}");
    if (request.action !== "review" && request.action !== "view") return jsonOutput({ error: "unknown action" });
    const reviewerName = String(request.userName || "").trim().slice(0, 40);
    if (!reviewerName) return jsonOutput({ error: "Ingresá tu nombre antes de marcar un evento." });
    const status = request.status === "confirmed" || request.status === "not_found" ? request.status : null;
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const events = readSharedEvents();
      const target = events.find((item) => item.identifier === String(request.eventIdentifier));
      if (!target) return jsonOutput({ error: "Ese evento ya no está en el historial." });
      if (request.action === "view") {
        const viewers = target.viewers || [];
        const alreadyViewed = viewers.some((viewer) => viewer.userName === reviewerName);
        if (alreadyViewed || viewers.length >= MAXIMUM_VIEWERS_PER_EVENT) return jsonOutput({ events: events, serverTime: Date.now() });
        target.viewers = viewers.concat([{ userName: reviewerName, viewedAt: Date.now() }]);
      } else {
        target.review = status ? { status: status, reviewerName: reviewerName, reviewedAt: Date.now() } : null;
      }
      saveSharedEvents(events, [target], []);
      return jsonOutput({ events: events, serverTime: Date.now() });
    } finally {
      lock.releaseLock();
    }
  } catch (error) {
    return jsonOutput({ error: error.message });
  }
}

// For an optional time-driven trigger (Triggers > Add trigger > refreshSharedEventsTrigger > every minute).
function refreshSharedEventsTrigger() {
  CacheService.getScriptCache().remove(EVENT_TRACKED_AT_CACHE_KEY);
  refreshSharedEventsIfStale();
}

// Compares the Waze feed with the stored list: adds new events, refreshes current ones, marks vanished ones
// as ended and drops anything last seen more than 24 hours ago. Runs at most once a minute, under a lock.
function refreshSharedEventsIfStale() {
  const cache = CacheService.getScriptCache();
  if (Date.now() - Number(cache.get(EVENT_TRACKED_AT_CACHE_KEY) || 0) < EVENT_REFRESH_MS) return;
  // Download Waze before taking the lock: the lock then only covers the quick read-modify-write, so a
  // "Visto" / "No ubicable" click (doPost) never waits seconds behind a Waze download. While another
  // request is already downloading, this poll skips the refresh and answers with the stored list at once.
  const wazeText = readFeed("waze", false);
  if (wazeText === null) return;
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;   // another request is already refreshing
  try {
    if (Date.now() - Number(cache.get(EVENT_TRACKED_AT_CACHE_KEY) || 0) < EVENT_REFRESH_MS) return;
    const now = Date.now();
    const alerts = (JSON.parse(wazeText).alerts || []).filter(isPriorityAlert);
    const events = readSharedEvents();
    const byIdentifier = {};
    events.forEach((item) => { byIdentifier[item.identifier] = item; });
    const currentIdentifiers = {};
    const changed = [];
    alerts.forEach((alert) => {
      const kind = alert.type === "ACCIDENT" ? "accident" : "stopped";
      const identifier = String(alert.uuid || alert.location.x + "," + alert.location.y);
      currentIdentifiers[identifier] = true;
      const previous = byIdentifier[identifier];
      const updated = {
        identifier: identifier, kind: kind,
        label: PRIORITY_LABELS[alert.subtype] || (kind === "accident" ? "Accidente" : "Vehículo detenido"),
        iconName: kind === "accident" ? "car-front" : "car", color: PRIORITY_COLORS[kind],
        street: alert.street || "", city: alert.city || "", description: alert.reportDescription || "",
        coordinates: [Number(alert.location.y), Number(alert.location.x)],
        publishedAt: Number(alert.pubMillis) || 0,
        firstSeenAt: previous ? previous.firstSeenAt : now, lastSeenAt: now,
        isActive: true, endedAt: null, review: previous ? previous.review : null,
        viewers: previous ? previous.viewers || [] : []
      };
      if (previous) Object.assign(previous, updated); else { events.push(updated); byIdentifier[identifier] = updated; }
      changed.push(byIdentifier[identifier]);
    });
    events.forEach((item) => {
      if (item.isActive && !currentIdentifiers[item.identifier]) { item.isActive = false; item.endedAt = now; changed.push(item); }
    });
    const expired = events.filter((item) => item.lastSeenAt + EVENT_RETENTION_MS < now);
    const kept = events.filter((item) => item.lastSeenAt + EVENT_RETENTION_MS >= now);
    saveSharedEvents(kept, changed.filter((item) => kept.indexOf(item) !== -1), expired);
    cache.put(EVENT_TRACKED_AT_CACHE_KEY, String(Date.now()), 600);
  } finally {
    lock.releaseLock();
  }
}

function isPriorityAlert(alert) {
  if (!alert.location || !isFinite(alert.location.x) || !isFinite(alert.location.y)) return false;
  return alert.type === "ACCIDENT" || STOPPED_VEHICLE_SUBTYPES.indexOf(alert.subtype) !== -1;
}

// The whole list, newest first: from the cache copy, or rebuilt from Script Properties when it expired.
function readSharedEvents() {
  const cached = readCache(EVENT_LIST_CACHE_KEY);
  if (cached !== null) return JSON.parse(cached);
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  const now = Date.now();
  const events = Object.keys(allProperties)
    .filter((key) => key.indexOf(EVENT_PROPERTY_PREFIX) === 0)
    .map((key) => JSON.parse(allProperties[key]))
    .filter((item) => item.lastSeenAt + EVENT_RETENTION_MS >= now)
    .sort((first, second) => second.firstSeenAt - first.firstSeenAt);
  writeCache(EVENT_LIST_CACHE_KEY, JSON.stringify(events), 21600);
  return events;
}

// Writes only the changed events to Script Properties (one batched call), removes expired ones,
// and replaces the cached copy of the whole list.
function saveSharedEvents(allEvents, changedEvents, expiredEvents) {
  const properties = PropertiesService.getScriptProperties();
  if (changedEvents.length) {
    const batch = {};
    changedEvents.forEach((item) => { batch[EVENT_PROPERTY_PREFIX + item.identifier] = JSON.stringify(item); });
    properties.setProperties(batch);
  }
  expiredEvents.forEach((item) => properties.deleteProperty(EVENT_PROPERTY_PREFIX + item.identifier));
  allEvents.sort((first, second) => second.firstSeenAt - first.firstSeenAt);
  writeCache(EVENT_LIST_CACHE_KEY, JSON.stringify(allEvents), 21600);
}

// Remembers that `userName` just polled and returns everyone seen in the last 35 seconds.
// Two polls landing at the same instant can drop one name for a single cycle; the next poll restores it.
function recordPresence(userName) {
  const cache = CacheService.getScriptCache();
  let presence = {};
  try { presence = JSON.parse(cache.get(PRESENCE_CACHE_KEY) || "{}"); } catch (error) { presence = {}; }
  const now = Date.now();
  if (userName) presence[userName] = now;
  Object.keys(presence).forEach((name) => { if (now - presence[name] > PRESENCE_WINDOW_MS) delete presence[name]; });
  cache.put(PRESENCE_CACHE_KEY, JSON.stringify(presence), 120);
  return Object.keys(presence).sort();
}
