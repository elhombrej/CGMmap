// ---- Controller marks: what operators say about each Omnia traffic-light controller ------------------------
// "on" (green ring), "off" (red ring) or "viewed" (light blue ring: someone opened it, nobody marked it yet).
// Unlike the Waze events in SharedEvents.gs, a mark has no expiry: it stays until an operator changes or removes it, or
// until the failure it was made for is over. Only the browsers can read Omnia, so they tell when that happens
// (src/controllers/controllerMarks.ts decides it) and resetControllerMarks takes the mark off. An "on" or "off" of today
// then goes to the history of the controller, which is only information and is forgotten when the day ends.
//
// handleSharedState (SharedEvents.gs) sends the marks and the history with every ?src=state answer, and doPost hands the
// "controllerMark" and "controllerMarkReset" actions to this file. In the page, src/hooks/useSharedState.ts reads and
// sends them. Local development runs this same file (server/controllerMarks.ts).
//
// Script Properties hold one entry per marked controller ("cm:<Omnia controller id>", under 150 bytes) and one per
// controller with history ("cmh:<Omnia controller id>"), prefixes the event clean-up never touches. CacheService only
// holds copies, so the frequent polls do not use the Properties quota.

const CONTROLLER_MARK_PROPERTY_PREFIX = "cm:";
const CONTROLLER_MARK_HISTORY_PROPERTY_PREFIX = "cmh:";
const CONTROLLER_MARKS_CACHE_KEY = "controller_marks";
const CONTROLLER_MARK_HISTORY_CACHE_KEY = "controller_mark_history";
const CONTROLLER_MARKS_CACHE_SECONDS = 3600;
const CONTROLLER_MARK_STATES = ["on", "off", "viewed"];
const CONTROLLER_MARK_HISTORY_MAXIMUM = 10;   // per controller

// { marks, history } for the polls (handleSharedState), both by controller id. A mark is { state, userName, markedAt,
// status }, where `status` is what Omnia reported when it was made; `history` lists the earlier marks of today, oldest
// first, each with the moment it was taken off (`clearedAt`).
// The cached copy is rebuilt only under the lock: otherwise a poll that read the properties just before someone's
// click could save its older list over the new one. When the lock is busy the poll answers without caching.
function readControllerMarks() {
  const cachedMarks = readCache(CONTROLLER_MARKS_CACHE_KEY);
  const cachedHistory = readCache(CONTROLLER_MARK_HISTORY_CACHE_KEY);
  if (cachedMarks !== null && cachedHistory !== null) return { marks: JSON.parse(cachedMarks), history: historyOfToday(JSON.parse(cachedHistory)) };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return readStoredControllerMarks();
  try {
    const stored = readStoredControllerMarks();
    cacheControllerMarks(stored);
    return stored;
  } finally {
    lock.releaseLock();
  }
}

// Called only under the lock, by every function here that read or changed the stored entries.
function cacheControllerMarks(stored) {
  writeCache(CONTROLLER_MARKS_CACHE_KEY, JSON.stringify(stored.marks), CONTROLLER_MARKS_CACHE_SECONDS);
  writeCache(CONTROLLER_MARK_HISTORY_CACHE_KEY, JSON.stringify(stored.history), CONTROLLER_MARKS_CACHE_SECONDS);
}

// { marks, history } straight from Script Properties. An unreadable entry is skipped, never deleted.
function readStoredControllerMarks() {
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  const readEntries = (prefix) => {
    const entries = {};
    Object.keys(allProperties).filter((key) => key.indexOf(prefix) === 0).forEach((key) => {
      try { entries[key.slice(prefix.length)] = JSON.parse(allProperties[key]); }
      catch (error) { console.warn("unreadable controller mark " + key + ": " + error.message); }
    });
    return entries;
  };
  return { marks: readEntries(CONTROLLER_MARK_PROPERTY_PREFIX), history: historyOfToday(readEntries(CONTROLLER_MARK_HISTORY_PROPERTY_PREFIX)) };
}

// Leaves out the marks made before today, and the controllers left without any.
function historyOfToday(history) {
  const dayStart = Date.parse(localToday() + "T00:00:00Z") - TT_OFFSET_MINUTES * 60000;
  const today = {};
  Object.keys(history).forEach((controllerIdentifier) => {
    const pastMarks = history[controllerIdentifier].filter((pastMark) => pastMark.markedAt >= dayStart);
    if (pastMarks.length) today[controllerIdentifier] = pastMarks;
  });
  return today;
}

function controllerMarksAnswer(stored) {
  return { controllerMarks: stored.marks, controllerMarkHistory: stored.history, serverTime: Date.now() };
}

// POST {"action":"controllerMarkReset", marks:[{ controllerIdentifier, markedAt }]}: the failure behind each of these marks
// is over. Several browsers send the same reset, so one whose mark is gone or was made again since then does nothing.
// Answers like saveControllerMark.
function resetControllerMarks(request) {
  if (!Array.isArray(request.marks)) return { error: "Lista de marcas inválida." };
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return { error: "El servidor está ocupado." };   // the browser asks again with its next reading
  try {
    const stored = readStoredControllerMarks();
    const properties = PropertiesService.getScriptProperties();
    const clearedAt = Date.now();
    request.marks.slice(0, 500).forEach((item) => {
      const controllerIdentifier = String((item && item.controllerIdentifier) || "");
      if (!Object.prototype.hasOwnProperty.call(stored.marks, controllerIdentifier)) return;
      const mark = stored.marks[controllerIdentifier];
      if (mark.markedAt !== item.markedAt) return;
      // Only having been opened says nothing about the controller, so it is not kept.
      if (mark.state !== "viewed") {
        const pastMarks = (stored.history[controllerIdentifier] || []).concat([Object.assign({}, mark, { clearedAt: clearedAt })]);
        const changed = {};
        changed[controllerIdentifier] = pastMarks.slice(-CONTROLLER_MARK_HISTORY_MAXIMUM);
        const kept = historyOfToday(changed)[controllerIdentifier];
        if (kept) {
          stored.history[controllerIdentifier] = kept;
          properties.setProperty(CONTROLLER_MARK_HISTORY_PROPERTY_PREFIX + controllerIdentifier, JSON.stringify(kept));
        }
      }
      delete stored.marks[controllerIdentifier];
      properties.deleteProperty(CONTROLLER_MARK_PROPERTY_PREFIX + controllerIdentifier);
    });
    cacheControllerMarks(stored);
    return controllerMarksAnswer(stored);
  } finally {
    lock.releaseLock();
  }
}

// POST {"action":"controllerMark", controllerIdentifier, state, status, userName}: `state` null removes the mark and
// `status` is what Omnia reports for the controller at that moment (a page from before 2.87.0 does not send it).
// "viewed" is sent when someone opens a controller and never replaces a mark that is already there.
// Answers { controllerMarks, controllerMarkHistory, serverTime } with the whole lists, or { error }.
function saveControllerMark(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!userName) return { error: "Ingresá tu nombre antes de marcar un controlador." };
  const controllerIdentifier = String(request.controllerIdentifier || "");
  const isKnownState = request.state === null || CONTROLLER_MARK_STATES.indexOf(request.state) !== -1;
  if (!isKnownState || !/^[\w-]{1,20}$/.test(controllerIdentifier)) return { error: "Marca de controlador inválida." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const stored = readStoredControllerMarks();
    const marks = stored.marks;
    const properties = PropertiesService.getScriptProperties();
    const propertyKey = CONTROLLER_MARK_PROPERTY_PREFIX + controllerIdentifier;
    if (request.state === null) {
      properties.deleteProperty(propertyKey);
      delete marks[controllerIdentifier];
    } else if (request.state !== "viewed" || !marks[controllerIdentifier]) {
      marks[controllerIdentifier] = { state: request.state, userName: userName, markedAt: Date.now() };
      if (request.status) marks[controllerIdentifier].status = String(request.status).slice(0, 40);
      properties.setProperty(propertyKey, JSON.stringify(marks[controllerIdentifier]));
    }
    cacheControllerMarks(stored);
    return controllerMarksAnswer(stored);
  } finally {
    lock.releaseLock();
  }
}
