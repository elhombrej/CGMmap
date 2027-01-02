// ---- Shared events: accidents and stopped vehicles with "Visto" / "No ubicable" reviews -------------------
// The React map (src/hooks/useSharedState.ts) polls ?src=state every 10 s and sends reviews with doPost.
// Every operator sees the same list of what Waze reports right now. There is no history: an event is deleted
// a little over three hours after it leaves the Waze feed. The grace period covers Waze dropping an alert and
// sending it again, often with a new identifier, so its review and comments are not lost when it comes back.
//
// Storage, no database:
//   Script Properties hold one entry per event ("ev:<id>") so reviews survive a lost cache copy.
//   CacheService holds a copy of the whole list ("ev_list") so the 10-second polls do not use the daily
//   Properties read quota; the copy is rewritten after every change and rebuilt from Properties if it expires.
// The event list is refreshed from Waze at most once a minute, by whichever poll arrives first after that.
// Optional: add a time-driven trigger for refreshSharedEventsTrigger (every minute) to keep the list
// current even while nobody has the map open.

const EVENT_PROPERTY_PREFIX = "ev:";
const EVENT_LIST_CACHE_KEY = "ev_list";
const EVENT_TRACKED_AT_CACHE_KEY = "ev_tracked_at";
const EVENT_SWEPT_CACHE_KEY = "ev_swept";
const PRESENCE_CACHE_KEY = "presence";
// Kept this long after Waze last reported it, so a re-sent report still finds its incident. A little more than the
// browser's memory of an incident (GROUP_GRACE_MILLISECONDS in src/waze/eventGroups.ts, 3 hours).
const EVENT_RETENTION_MS = 195 * 60 * 1000;
const EVENT_REFRESH_MS = 55 * 1000;
const PRESENCE_WINDOW_MS = 35 * 1000;   // a user counts as online if they polled in the last 35 s
const STOPPED_VEHICLE_SUBTYPES = ["HAZARD_ON_ROAD_CAR_STOPPED", "HAZARD_ON_SHOULDER_CAR_STOPPED"];
const PRIORITY_LABELS = {
  ACCIDENT_MAJOR: "Accidente grave", ACCIDENT_MINOR: "Accidente leve",
  HAZARD_ON_ROAD_CAR_STOPPED: "Vehículo detenido", HAZARD_ON_SHOULDER_CAR_STOPPED: "Vehículo detenido en banquina"
};
const PRIORITY_COLORS = { accident: "#e5252f", stopped: "#ea580c" };
// Script Properties hold at most 500 KB in total (every property of the project together). The event list
// is kept under this budget so reviews, comments and the traffic-light marks always have room to be written:
// when a busy day goes over it, the oldest ended events nobody reviewed or commented are dropped first.
const EVENT_STORAGE_BUDGET_BYTES = 330 * 1024;


// GET ?src=state&user=Name -> { events, controllerMarks, controllerMarkHistory, onlineUserNames, serverTime }
function handleSharedState(event) {
  // A failed Waze download must not hide the stored events and reviews: they are answered anyway.
  try { refreshSharedEventsIfStale(); } catch (error) { console.warn("event refresh failed: " + error.message); }
  const userName = String(event.parameter.user || "").trim().slice(0, 40);
  const events = readSharedEvents();
  // Keeps for the day the ones an operator opened or marked (DayReport.gs).
  try { syncDayReportEvents(events, 60000); } catch (error) { console.warn("day report sync failed: " + error.message); }
  const stored = readControllerMarks();
  return { events: events, controllerMarks: stored.marks, controllerMarkHistory: stored.history, onlineUserNames: recordPresence(userName), serverTime: Date.now() };
}

// POST {"action":"review", ...} stores a "Visto" / "No ubicable" decision.
// POST {"action":"comment", text} adds an operator note to the event.
// POST {"action":"relocate", coordinates} stores the corrected point of the incident (validatedCoordinates).
// POST {"action":"view", ...} records that someone opened the event's popup (light blue ring on the map,
// and the "Abierto por" list in the popup). Each name is kept once, with the time it first opened the event.
// The page sends both as text/plain so the browser makes no CORS preflight.
const MAXIMUM_VIEWERS_PER_EVENT = 30;
const MAXIMUM_COMMENTS_PER_EVENT = 15;

function doPost(event) {
  try {
    const request = JSON.parse((event.postData && event.postData.contents) || "{}");
    if (request.action === "login") return jsonOutput(handleLogin(request));   // needs no token (Auth.gs)
    if (request.action === "readDiagnosticLog") return jsonOutput(handleReadDiagnosticLog(request));   // needs its own key instead (DiagnosticLog.gs)
    if (!isTokenValid(request.token)) return jsonOutput({ error: AUTH_ERROR_TEXT });
    if (isAdminAction(request.action)) return jsonOutput(handleAdminAction(request));   // refuses operators' tokens (Admin.gs)
    if (request.action === "omniaLogin") return jsonOutput(handleOmniaLogin());   // Auth.gs
    if (request.action === "ottoAccount") return jsonOutput(handleOttoAccount(request));   // OttoAccounts.gs
    if (request.action === "diagnosticLog") return jsonOutput(handleDiagnosticLog(request));   // DiagnosticLog.gs
    if (request.action === "trafficLightMark") return jsonOutput(saveTrafficLightMarks(request));
    if (request.action === "controllerMark") return jsonOutput(saveControllerMark(request));   // ControllerMarks.gs
    if (request.action === "controllerMarkReset") return jsonOutput(resetControllerMarks(request));
    if (request.action === "dayReportControllers") return jsonOutput(saveDayReportControllers(request));   // DayReport.gs
    if (request.action === "dayReportEdit") return jsonOutput(saveDayReportEdit(request));
    if (request.action === "nameVote") return jsonOutput(saveNameVote(request));   // NameVote.gs
    if (request.action === "nameVoteOption") return jsonOutput(addNameVoteOption(request));
    if (request.action === "travelTimeHistory") return jsonOutput(saveTravelTimesHistory(request));   // TravelTimesHistory.gs
    // Recordings of incidents (Recordings.gs)
    if (request.action === "recordingSync") return jsonOutput(syncRecordings(request));
    if (request.action === "recordingClaim") return jsonOutput(claimRecording(request));
    if (request.action === "recordingAsk") return jsonOutput(askForRecordings(request));
    if (request.action === "recordingUpload") return jsonOutput(uploadRecording(request));
    if (request.action === "recordingDownload") return jsonOutput(downloadRecording(request));
    if (request.action === "solve") return jsonOutput(saveSolvedEvents(request));
    if (request.action === "changeKind") return jsonOutput(saveChangedKind(request));
    if (request.action === "posted") return jsonOutput(savePostedEvents(request));
    if (request.action !== "review" && request.action !== "view" && request.action !== "comment" && request.action !== "relocate") return jsonOutput({ error: "unknown action" });
    const reviewerName = String(request.userName || "").trim().slice(0, 40);
    if (!reviewerName) return jsonOutput({ error: "Ingresá tu nombre antes de marcar un evento." });
    const status = request.status === "confirmed" || request.status === "not_found" ? request.status : null;
    const lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      const events = readSharedEvents();
      const target = events.find((item) => item.identifier === String(request.eventIdentifier));
      if (!target) return jsonOutput({ error: "Ese evento ya terminó en Waze." });
      if (request.action === "view") {
        const viewers = target.viewers || [];
        const alreadyViewed = viewers.some((viewer) => viewer.userName === reviewerName);
        if (alreadyViewed || viewers.length >= MAXIMUM_VIEWERS_PER_EVENT) return jsonOutput({ events: events, serverTime: Date.now() });
        target.viewers = viewers.concat([{ userName: reviewerName, viewedAt: Date.now() }]);
      } else if (request.action === "relocate") {
        // The corrected point of the incident ("Reubicar"); null clears it and goes back to Waze's point.
        const point = request.coordinates;
        const isValidPoint = Array.isArray(point) && isFinite(Number(point[0])) && isFinite(Number(point[1]));
        if (point && !isValidPoint) return jsonOutput({ error: "Punto inválido." });
        target.validatedCoordinates = isValidPoint ? [Number(point[0]), Number(point[1])] : null;
        target.validatedBy = isValidPoint ? reviewerName : "";
        target.validatedAt = isValidPoint ? Date.now() : 0;
      } else if (request.action === "comment") {
        const text = String(request.text || "").trim().slice(0, 200);
        if (!text) return jsonOutput({ error: "El comentario está vacío." });
        // Only the newest are kept: one Script Property holds at most 9 KB per event.
        target.comments = (target.comments || []).concat([{ userName: reviewerName, text: text, createdAt: Date.now() }]).slice(-MAXIMUM_COMMENTS_PER_EVENT);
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

// POST {"action":"solve", eventIdentifiers, isSolved}: an operator says that the incident is over ("Retirado"), or takes
// it back. Waze may list it for hours more, so `isActive` keeps saying what Waze says and the page looks at `solvedAt`.
function saveSolvedEvents(request) {
  return changeSharedEvents(request, (item, userName) => {
    if (request.isSolved) { item.solvedAt = Date.now(); item.solvedBy = userName; }
    else { delete item.solvedAt; delete item.solvedBy; }
  });
}

// POST {"action":"changeKind", eventIdentifiers, kind}: an operator says that a stopped vehicle is an accident, or the
// other way round. `kind` keeps saying what Waze says, so the next refresh does not undo it, and `correctedKind` counts
// over it (src/waze/incidentKind.ts, DayReport.gs).
function saveChangedKind(request) {
  if (request.kind !== "accident" && request.kind !== "stopped") return { error: "Tipo de incidente inválido." };
  return changeSharedEvents(request, (item, userName) => {
    item.correctedKind = request.kind;
    item.correctedBy = userName;
    item.correctedAt = Date.now();
    item.correctedOrigin = item.validatedCoordinates || item.coordinates;
  });
}

// POST {"action":"posted", eventIdentifiers}: an operator published the incident on X. The newest post counts.
function savePostedEvents(request) {
  return changeSharedEvents(request, (item, userName) => {
    item.postedAt = Date.now();
    item.postedBy = userName;
  });
}

// Runs `change(item, userName)` on each event of `request.eventIdentifiers`, under the lock, and stores them.
function changeSharedEvents(request, change) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!userName) return { error: "Ingresá tu nombre antes de marcar un evento." };
  const identifiers = (Array.isArray(request.eventIdentifiers) ? request.eventIdentifiers : []).map(String).slice(0, 50);
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const events = readSharedEvents();
    const targets = events.filter((item) => identifiers.indexOf(item.identifier) !== -1);
    if (!targets.length) return { error: "Ese evento ya terminó en Waze." };
    targets.forEach((item) => change(item, userName));
    saveSharedEvents(events, targets, []);
    return { events: events, serverTime: Date.now() };
  } finally {
    lock.releaseLock();
  }
}

// For an optional time-driven trigger (Triggers > Add trigger > refreshSharedEventsTrigger > every minute).
function refreshSharedEventsTrigger() {
  CacheService.getScriptCache().remove(EVENT_TRACKED_AT_CACHE_KEY);
  refreshSharedEventsIfStale();
}

// Compares the Waze feed with the stored list: adds new events, refreshes current ones, marks vanished ones
// as ended and drops anything Waze has not reported for EVENT_RETENTION_MS. Runs at most once a minute, under a lock.
function refreshSharedEventsIfStale() {
  const cache = CacheService.getScriptCache();
  if (Date.now() - Number(cache.get(EVENT_TRACKED_AT_CACHE_KEY) || 0) < EVENT_REFRESH_MS) return;
  // Download Waze before taking the lock: the lock then only covers the quick read-modify-write, so a
  // "Visto" / "No ubicable" click (doPost) never waits seconds behind a Waze download. While another
  // request is already downloading, this poll skips the refresh and answers with the stored list at once.
  const wazeText = readFeed("waze", false);
  if (wazeText === null) return;
  // An answer without its list of alerts says nothing about what ended: only a complete one can end an event.
  const waze = JSON.parse(wazeText);
  if (!Array.isArray(waze.alerts)) return console.warn("Waze answered without alerts: nothing changes");
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return;   // another request is already refreshing
  try {
    if (Date.now() - Number(cache.get(EVENT_TRACKED_AT_CACHE_KEY) || 0) < EVENT_REFRESH_MS) return;
    const now = Date.now();
    const alerts = waze.alerts.filter(isPriorityAlert);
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
        heading: isFinite(parseFloat(alert.magvar)) ? Number(alert.magvar) : null,
        publishedAt: Number(alert.pubMillis) || 0,
        firstSeenAt: previous ? previous.firstSeenAt : now, lastSeenAt: now,
        isActive: true, endedAt: null, review: previous ? previous.review : null,
        viewers: previous ? previous.viewers || [] : [],
        comments: previous ? previous.comments || [] : []
      };
      if (!previous) Object.assign(updated, inheritedKind(events, updated));
      if (previous) Object.assign(previous, updated); else { events.push(updated); byIdentifier[identifier] = updated; }
      changed.push(byIdentifier[identifier]);
    });
    events.forEach((item) => {
      if (item.isActive && !currentIdentifiers[item.identifier]) { item.isActive = false; item.endedAt = now; changed.push(item); }
    });
    const expired = events.filter((item) => item.lastSeenAt + EVENT_RETENTION_MS < now);
    const kept = events.filter((item) => item.lastSeenAt + EVENT_RETENTION_MS >= now);
    trimEventsToBudget(kept).forEach((item) => { kept.splice(kept.indexOf(item), 1); expired.push(item); });
    // Once an hour, delete any event property the list no longer holds (left behind by older versions or
    // a lost cache copy) before writing, so the 500 KB store never fills up with forgotten events.
    if (!cache.get(EVENT_SWEPT_CACHE_KEY)) {
      deleteStrayEventProperties(kept);
      cache.put(EVENT_SWEPT_CACHE_KEY, "1", 3600);
    }
    saveSharedEvents(kept, changed.filter((item) => kept.indexOf(item) !== -1), expired);
    cache.put(EVENT_TRACKED_AT_CACHE_KEY, String(Date.now()), 600);
  } finally {
    lock.releaseLock();
  }
}

// Waze often sends the same incident again as another report. One that starts where an operator changed the kind of a
// report like it gets that kind too, or the incident would show twice. The distances and the 10 minutes are the ones of
// src/waze/eventGroups.ts; `correctedOrigin`, where the operator changed it, keeps the kind from going report by report
// along an avenue. Local development has the same in server/eventTracker.ts.
function inheritedKind(events, report) {
  const source = events
    .filter((item) => item.correctedKind && item.correctedKind !== item.kind && item.kind === report.kind && !item.solvedAt)
    .filter((item) => report.firstSeenAt - item.lastSeenAt <= 10 * 60 * 1000 && metersBetween(item.correctedOrigin || item.coordinates, report.coordinates) <= 1000)
    .filter((item) => {
      const meters = metersBetween(item.validatedCoordinates || item.coordinates, report.coordinates);
      return meters <= 200 || (meters <= 500 && (!item.street || !report.street || item.street === report.street));
    })
    .sort((first, second) => second.correctedAt - first.correctedAt)[0];
  return source ? { correctedKind: source.correctedKind, correctedBy: source.correctedBy, correctedAt: source.correctedAt, correctedOrigin: source.correctedOrigin } : {};
}

// Good enough for the few hundred meters compared here.
function metersBetween(first, second) {
  const northward = (second[0] - first[0]) * 111320;
  const eastward = (second[1] - first[1]) * 111320 * Math.cos((first[0] * Math.PI) / 180);
  return Math.sqrt(northward * northward + eastward * eastward);
}

function isPriorityAlert(alert) {
  if (!alert.location || !isFinite(alert.location.x) || !isFinite(alert.location.y)) return false;
  return alert.type === "ACCIDENT" || STOPPED_VEHICLE_SUBTYPES.indexOf(alert.subtype) !== -1;
}

// The whole list, newest first: from the cache copy, or rebuilt from Script Properties when it expired.
// The rebuild also deletes the properties of events past EVENT_RETENTION_MS: while the cache copy is missing,
// the refresh cannot see them, so without this they would stay in Script Properties for ever.
function readSharedEvents() {
  const cached = readCache(EVENT_LIST_CACHE_KEY);
  if (cached !== null) return JSON.parse(cached).map(withDisplayFields);
  const properties = PropertiesService.getScriptProperties();
  const allProperties = properties.getProperties();
  const now = Date.now();
  const events = [];
  Object.keys(allProperties)
    .filter((key) => key.indexOf(EVENT_PROPERTY_PREFIX) === 0)
    .forEach((key) => {
      let item = null;
      try { item = JSON.parse(allProperties[key]); } catch (error) { item = null; }
      if (item && item.lastSeenAt + EVENT_RETENTION_MS >= now) events.push(withDisplayFields(item));
      else properties.deleteProperty(key);
    });
  events.sort((first, second) => second.firstSeenAt - first.firstSeenAt);
  writeCache(EVENT_LIST_CACHE_KEY, JSON.stringify(events.map(storedForm)), 21600);
  return events;
}

// Writes only the changed events to Script Properties (one batched call), removes expired ones,
// and replaces the cached copy of the whole list. If the store is full anyway (for example after an older
// version left stray properties), every event property not in the list is deleted and the write is retried.
function saveSharedEvents(allEvents, changedEvents, expiredEvents) {
  const properties = PropertiesService.getScriptProperties();
  expiredEvents.forEach((item) => properties.deleteProperty(EVENT_PROPERTY_PREFIX + item.identifier));
  if (changedEvents.length) {
    const batch = {};
    changedEvents.forEach((item) => { batch[EVENT_PROPERTY_PREFIX + item.identifier] = JSON.stringify(storedForm(item)); });
    try {
      properties.setProperties(batch);
    } catch (error) {
      console.warn("event write failed, cleaning Script Properties: " + error.message);
      deleteStrayEventProperties(allEvents);
      properties.setProperties(batch);
    }
  }
  allEvents.sort((first, second) => second.firstSeenAt - first.firstSeenAt);
  writeCache(EVENT_LIST_CACHE_KEY, JSON.stringify(allEvents.map(storedForm)), 21600);
}

// Deletes every "ev:" property whose event is not in `keptEvents`.
function deleteStrayEventProperties(keptEvents) {
  const properties = PropertiesService.getScriptProperties();
  const keptKeys = {};
  keptEvents.forEach((item) => { keptKeys[EVENT_PROPERTY_PREFIX + item.identifier] = true; });
  properties.getKeys().forEach((key) => {
    if (key.indexOf(EVENT_PROPERTY_PREFIX) === 0 && !keptKeys[key]) properties.deleteProperty(key);
  });
}

// Picks the events to drop so the stored list fits EVENT_STORAGE_BUDGET_BYTES. Active events are never
// dropped; among ended ones, those nobody reviewed, commented or opened go first, oldest first.
function trimEventsToBudget(events) {
  let totalBytes = 0;
  events.forEach((item) => { totalBytes += storedSize(item); });
  if (totalBytes <= EVENT_STORAGE_BUDGET_BYTES) return [];
  const hasOperatorWork = (item) => Boolean(item.review || item.validatedCoordinates || item.correctedKind || item.postedAt || (item.comments && item.comments.length));
  const candidates = events
    .filter((item) => !item.isActive)
    .sort((first, second) =>
      (hasOperatorWork(first) - hasOperatorWork(second)) ||
      ((first.viewers || []).length > 0) - ((second.viewers || []).length > 0) ||
      first.lastSeenAt - second.lastSeenAt);
  const dropped = [];
  for (const item of candidates) {
    if (totalBytes <= EVENT_STORAGE_BUDGET_BYTES) break;
    totalBytes -= storedSize(item);
    dropped.push(item);
  }
  return dropped;
}

function storedSize(item) {
  return EVENT_PROPERTY_PREFIX.length + item.identifier.length + JSON.stringify(storedForm(item)).length;
}

// The colour and icon follow from the kind, so they are not stored; they are put back when reading.
function storedForm(item) {
  const copy = Object.assign({}, item);
  delete copy.iconName;
  delete copy.color;
  return copy;
}

function withDisplayFields(item) {
  item.iconName = item.kind === "accident" ? "car-front" : "car";
  item.color = PRIORITY_COLORS[item.kind] || PRIORITY_COLORS.stopped;
  return item;
}

// GET ?src=storage -> how full Script Properties are (sizes only, no values).
function handleStorageReport() {
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  const report = { propertyCount: 0, totalBytes: 0, eventPropertyCount: 0, eventBytes: 0, limitBytes: 500 * 1024, largest: [] };
  Object.keys(allProperties).forEach((key) => {
    const bytes = key.length + String(allProperties[key]).length;
    report.propertyCount++;
    report.totalBytes += bytes;
    if (key.indexOf(EVENT_PROPERTY_PREFIX) === 0) { report.eventPropertyCount++; report.eventBytes += bytes; }
    else report.largest.push({ key: key, bytes: bytes });
  });
  report.largest = report.largest.sort((first, second) => second.bytes - first.bytes).slice(0, 5);
  return report;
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
