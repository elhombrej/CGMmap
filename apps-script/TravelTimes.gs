// ---- Acyclica travel times: one value per route per 15 minutes, for one local day -------------------
// The routes below become the table columns, each tagged with the shift whose publishing it feeds:
// - Vespertino (15:45 to 20:30): the 14 evening VMS signs. Their Acyclica names start with "VMS <code> ...",
//   so they are found by that pattern.
// - Matutino (6:15 to 10:00; the report covers 7:00 to 10:00): the 7 morning points. Most are "ORET ..."
//   routes and "VMS 1.2" has no "a", so each is pinned to its Acyclica id (checked against the inventory
//   on 2026-12-13). The map's "Para publicar" list (src/travelTimes/publishReference.json) uses the same codes.
// The Script Property ACYCLICA_ROUTE_IDS still overrides any of them (see getAcyclicaRoutes).
const TT_ROUTES = [
  { code: "2.1a", shift: "Vespertino" }, { code: "2.1b", shift: "Vespertino" },
  { code: "2.2a", shift: "Vespertino" }, { code: "2.2b", shift: "Vespertino" },
  { code: "4.1a", shift: "Vespertino" }, { code: "4.1b", shift: "Vespertino" },
  { code: "4.2a", shift: "Vespertino" }, { code: "4.2b", shift: "Vespertino" },
  { code: "5.1", shift: "Vespertino" }, { code: "5.2a", shift: "Vespertino" }, { code: "5.2b", shift: "Vespertino" },
  { code: "6.1", shift: "Vespertino" }, { code: "6.2", shift: "Vespertino" }, { code: "6.3", shift: "Vespertino" },
  { code: "1.1", shift: "Matutino", id: 4951 },            // VMS 1.1 H.Yrigoyen - Bvar. España
  { code: "1.2a", shift: "Matutino", id: 4952 },           // VMS 1.2 H. Yrigoyen - C. Vieja x Rambla
  { code: "italia-hy", shift: "Matutino", id: 6274 },      // ORET Av. Italia: French > H.Yrigoyen
  { code: "italia-byo", shift: "Matutino", id: 6276 },     // ORET Av. Italia: French > B. y Ordoñez
  { code: "italia-total", shift: "Matutino", id: 6277 },   // ORET: Total - Av Italia - Entrada
  { code: "rambla-espana", shift: "Matutino", id: 6282 },  // ORET Rambla: Barradas > Bvar. España
  { code: "rambla-total", shift: "Matutino", id: 5401 },   // Total - Rambla - Entrada (not the old "zz" copies)
];
const TT_ROUTE_CODES = TT_ROUTES.map((route) => route.code);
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
  // During the shift the timer below normally has today's table ready; this path builds it on a cache miss.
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

// The full Acyclica route inventory ([{ id, name, ... }]), cached 6 hours. Used by getAcyclicaRoutes and the
// ?src=ttroutes diagnostic below.
function getAcyclicaInventory(settings) {
  const cache = CacheService.getScriptCache();
  const cached = cache.get("acy_inventory");
  if (cached) return JSON.parse(cached);
  const response = UrlFetchApp.fetch(settings.base + "/datastream/route/inventory/json", { headers: settings.headers, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("route inventory HTTP " + response.getResponseCode());
  const inventory = JSON.parse(response.getContentText()).map((route) => ({ id: route.id, name: route.name }));
  try { cache.put("acy_inventory", JSON.stringify(inventory), 21600); } catch (error) { /* too large for the cache: fetched again next time */ }
  return inventory;
}

function normalizeRouteName(text) { return String(text || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase(); }

// code -> { id, name }. A route with an id in TT_ROUTES takes that route; the others take the first route whose
// name contains "VMS <code>". The optional Script Property ACYCLICA_ROUTE_IDS, a JSON object such as
// {"4.1a": 1234}, pins a code to a specific route id instead, for signs whose Acyclica name changes.
function getAcyclicaRoutes(settings) {
  const cache = CacheService.getScriptCache();
  const pinnedText = PropertiesService.getScriptProperties().getProperty("ACYCLICA_ROUTE_IDS") || "{}";
  // The key covers TT_ROUTES too, so a new version of this file never reads a route list cached by an older one.
  const cacheKey = "acy_routes:" + Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, pinnedText + JSON.stringify(TT_ROUTES)));
  const cached = cache.get(cacheKey);
  if (cached) return JSON.parse(cached);
  const pinnedIds = JSON.parse(pinnedText);
  const inventory = getAcyclicaInventory(settings);
  const found = {};
  TT_ROUTES.forEach(({ code, id }) => {
    const pinnedId = pinnedIds[code] !== undefined ? pinnedIds[code] : id;
    const pattern = new RegExp("(^|\\s)vms\\s*" + code.replace(".", "\\.") + "(\\s|$)");
    const match = pinnedId !== undefined
      ? inventory.find((route) => String(route.id) === String(pinnedId))
      : inventory.find((route) => pattern.test(normalizeRouteName(route.name)));
    if (match) found[code] = { id: match.id, name: match.name };
  });
  cache.put(cacheKey, JSON.stringify(found), 21600);
  return found;
}

// ?src=ttroutes[&q=tres cruces] -> [{ id, name }] of the Acyclica inventory, optionally filtered by words in the name.
// Only route ids and names are returned, never the token.
function listAcyclicaRoutes(event) {
  const words = normalizeRouteName(event.parameter.q || "").split(/\s+/).filter(Boolean);
  return getAcyclicaInventory(acyclicaSettings()).filter((route) => {
    const name = normalizeRouteName(route.name);
    return words.every((word) => name.indexOf(word) >= 0);
  });
}

// ?src=ttprobe&day=YYYY-MM-DD&ids=1,2,3 -> { day, routes: [{ id, name, values }] } with the same 15-minute
// time-weighted values as the travel-time table, for comparing candidate routes. At most 20 ids per call.
function probeAcyclicaRoutes(event) {
  const day = event.parameter.day || localToday();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("bad day, use YYYY-MM-DD");
  const ids = String(event.parameter.ids || "").split(",").map((id) => id.trim()).filter(Boolean).slice(0, 20);
  if (!ids.length) throw new Error("ids missing, use ids=1,2,3");
  const settings = acyclicaSettings();
  const namesById = {};
  getAcyclicaInventory(settings).forEach((route) => { namesById[String(route.id)] = route.name; });
  const [year, month, dayOfMonth] = day.split("-").map(Number);
  const dayStartMs = Date.UTC(year, month - 1, dayOfMonth) - TT_OFFSET_MINUTES * 60000;
  const startSeconds = dayStartMs / 1000, endSeconds = startSeconds + 86399;
  // kind=segment probes Acyclica segment ids (the "segs" of a route in the inventory) instead of route ids,
  // to check whether the Acyclica screen builds a multi-segment route's time from its segments.
  const kind = event.parameter.kind === "segment" ? "segment" : "route";
  const responses = UrlFetchApp.fetchAll(ids.map((id) => ({
    url: `${settings.base}/datastream/${kind}/csv/time/${id}/${startSeconds}/${endSeconds}`, headers: settings.headers, muteHttpExceptions: true })));
  return {
    day,
    kind,
    routes: ids.map((id, index) => {
      const response = responses[index];
      if (response.getResponseCode() !== 200) return { id, name: namesById[id] || "", error: "HTTP " + response.getResponseCode() };
      return { id, name: namesById[id] || "", values: slotAverages(parseStrengthCsv(response.getContentText()), dayStartMs, 96) };
    }),
  };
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
    if (response.getResponseCode() !== 200) { byCode[code] = { error: "HTTP " + response.getResponseCode() }; return; }
    const points = parseStrengthCsv(response.getContentText());
    // The averages carry a reading forward for up to an hour, so the automatic mode (src/admin/autoSend/) needs its real time.
    byCode[code] = { values: slotAverages(points, dayStartMs, slotCount), lastReadingAt: points.length ? points[points.length - 1][0] : null };
  });
  const columns = TT_ROUTES.map(({ code, shift }) => {
    const route = routes[code];
    if (!route) return { code, shift, name: "", values: new Array(slotCount).fill(null), error: "route not found in Acyclica" };
    return { code, shift, id: route.id, name: route.name, ...byCode[code], values: byCode[code].values || new Array(slotCount).fill(null) };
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
// slotMs defaults to 15 minutes; the communication report below uses 1 minute.
function slotAverages(points, dayStartMs, slotCount, slotMs) {
  const slotLength = slotMs || TT_SLOT_MS;
  const result = new Array(slotCount).fill(null);
  let index = 0, currentValue = null, lastTime = null;
  for (let slot = 0; slot < slotCount; slot++) {
    const slotStart = dayStartMs + slot * slotLength, slotEnd = slotStart + slotLength;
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

// ---- Reporte de comunicacion: the last 10 minutes, one value per minute, for six "Total" routes ----------
// ?src=ttreport -> { generatedAt, firstMinute, minuteCount, columns: [{ code, id, name, values }] }. The rows are
// the 10 whole minutes before the request (asked at 16:23:40 -> 16:13 ... 16:22, each the time-weighted mean
// of its minute, like the 15-minute table). The routes are pinned by Acyclica id; their names are checked
// against the inventory so a renamed or removed route shows an error instead of wrong numbers.
const TT_REPORT_ROUTES = [
  { code: "Rambla", id: 5402, name: "Total - Rambla - Salida" },
  { code: "Av Italia", id: 6278, name: "Total - Av Italia - Salida (Desde 18/01/17)" },
  { code: "8 de Oct", id: 5471, name: "Total - 8 de Oct - Salida" },
  { code: "Gral Flores", id: 9233, name: "Total - Gral Flores - S -> N (DESDE 16/05/18)" },
  { code: "6.2", id: 9795, name: "VMS 6.2 Total - Colon-Palacio Legislativo - Salida" },
  { code: "6.3", id: 9793, name: "VMS 6.3 Total - Cerro-Palacio Legislativo - Salida" },
];
const TT_REPORT_MINUTES = 10;

// ?until=HH:MM (Montevideo time, today) asks for the 10 minutes before that time once it has passed: the document of a
// delivery keeps the travel times of its hour (src/components/ReportDocument.tsx).
function handleCommunicationReport(event) {
  const minuteMs = 60000;
  const untilMatch = /^(\d{2}):(\d{2})$/.exec(String((event && event.parameter.until) || ""));
  const dayStart = Date.parse(localToday() + "T00:00:00Z") - TT_OFFSET_MINUTES * minuteMs;
  const until = untilMatch ? dayStart + (Number(untilMatch[1]) * 60 + Number(untilMatch[2])) * minuteMs : Infinity;
  const firstMinute = Math.floor(Math.min(Date.now(), until) / minuteMs) * minuteMs - TT_REPORT_MINUTES * minuteMs;
  const cacheKey = "ttreport:" + firstMinute;
  const cached = readCache(cacheKey);
  if (cached) return cached;
  const settings = acyclicaSettings();
  const namesById = {};
  getAcyclicaInventory(settings).forEach((route) => { namesById[String(route.id)] = route.name; });
  // Starts an hour earlier so a reading taken before the window still counts (TT_HOLD_MS).
  const startSeconds = Math.floor((firstMinute - TT_HOLD_MS) / 1000);
  const endSeconds = Math.floor((firstMinute + TT_REPORT_MINUTES * minuteMs) / 1000);
  const responses = UrlFetchApp.fetchAll(TT_REPORT_ROUTES.map((route) => ({
    url: `${settings.base}/datastream/route/csv/time/${route.id}/${startSeconds}/${endSeconds}`, headers: settings.headers, muteHttpExceptions: true })));
  const columns = TT_REPORT_ROUTES.map((route, index) => {
    const empty = new Array(TT_REPORT_MINUTES).fill(null);
    const inventoryName = namesById[String(route.id)];
    if (!inventoryName) return { code: route.code, id: route.id, name: route.name, values: empty, error: "route not found in Acyclica" };
    const response = responses[index];
    if (response.getResponseCode() !== 200) return { code: route.code, id: route.id, name: inventoryName, values: empty, error: "HTTP " + response.getResponseCode() };
    return { code: route.code, id: route.id, name: inventoryName,
      values: slotAverages(parseStrengthCsv(response.getContentText()), firstMinute, TT_REPORT_MINUTES, minuteMs) };
  });
  const text = JSON.stringify({ generatedAt: Date.now(), firstMinute, minuteCount: TT_REPORT_MINUTES, columns });
  writeCache(cacheKey, text, 60);
  return text;
}

// ---- Acyclica sensors inside Montevideo, for the "Sensores Acyclica" layer and the sensor-down alerts ------
// ?src=sensors -> { generatedAt, sensors: [{ id, name, latitude, longitude, lastReport }] } where lastReport is
// the epoch milliseconds of the sensor's last report (Acyclica's device inventory gives it in seconds).
// The map decides what "down" means (no report for a while) and which sensors to ignore. Cached 60 seconds.
// Devices of the national roads office ("DNV - ...") and test units are left out: the CGM does not cover routes.
const SENSOR_AREA = { south: -34.94, north: -34.70, west: -56.45, east: -56.03 };   // Montevideo, not Canelones

function handleSensors() {
  const cached = readCache("sensors");
  if (cached) return cached;
  const settings = acyclicaSettings();
  const response = UrlFetchApp.fetch(settings.base + "/datastream/device/inventory/json", { headers: settings.headers, muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("device inventory HTTP " + response.getResponseCode());
  const sensors = JSON.parse(response.getContentText())
    .filter((device) => device.latitude >= SENSOR_AREA.south && device.latitude <= SENSOR_AREA.north
      && device.longitude >= SENSOR_AREA.west && device.longitude <= SENSOR_AREA.east)
    .filter((device) => !/^\s*(DNV\b|TEST\b)/i.test(String(device.name || "")))
    .map((device) => ({
      id: device.id,
      name: String(device.name || "").trim() || String(device.description || "").trim(),
      latitude: device.latitude,
      longitude: device.longitude,
      lastReport: (Number(device.last_report) || 0) * 1000,
    }));
  const text = JSON.stringify({ generatedAt: Date.now(), sensors });
  writeCache("sensors", text, 60);
  return text;
}

// ---- Shift timer: today's table is prepared ahead, so "Calcular" in the map answers from the cache -------
// refreshTravelTimesTrigger runs every 5 minutes (installed once by installTravelTimesTrigger) and, only
// during the two shifts (6:00 to 10:45 and 15:30 to 21:15 Montevideo time, each a little wider than the shift),
// rebuilds today's table and stores it under the same "tt:<day>" key that handleTravelTimes reads, kept
// 15 minutes. Outside those windows it returns at once without fetching. Each run is one Acyclica call per
// route (21), so about 126 runs and 2,650 calls per day, well inside the daily fetch quota (20,000).
const TT_TIMER_WINDOWS = [
  { firstMinute: 6 * 60, lastMinute: 10 * 60 + 45 },    // morning shift, 6:15 to 10:00
  { firstMinute: 15 * 60 + 30, lastMinute: 21 * 60 + 15 },   // evening shift, 15:45 to 20:30
];
const TT_TIMER_CACHE_SECONDS = 900;

function refreshTravelTimesTrigger() {
  const localNow = new Date(Date.now() + TT_OFFSET_MINUTES * 60000);
  const minuteOfDay = localNow.getUTCHours() * 60 + localNow.getUTCMinutes();
  if (!TT_TIMER_WINDOWS.some((window) => minuteOfDay >= window.firstMinute && minuteOfDay <= window.lastMinute)) return;
  const day = localToday();
  writeCache("tt:" + day, JSON.stringify(buildTravelTimes(day)), TT_TIMER_CACHE_SECONDS);
}

// Run once from the editor (select it and press Run): replaces any earlier copy of the timer with one
// that calls refreshTravelTimesTrigger every 5 minutes. The first run asks you to allow "triggers".
function installTravelTimesTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((trigger) => trigger.getHandlerFunction() === "refreshTravelTimesTrigger")
    .forEach((trigger) => ScriptApp.deleteTrigger(trigger));
  ScriptApp.newTrigger("refreshTravelTimesTrigger").timeBased().everyMinutes(5).create();
}
