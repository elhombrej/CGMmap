// ---- Controller marks: what operators say about each Omnia traffic-light controller ------------------------
// "on" (green ring), "off" (red ring) or "viewed" (light blue ring: someone opened it, nobody marked it yet).
// Unlike the Waze events in SharedEvents.gs, a mark never expires: it stays until an operator changes or removes it.
//
// handleSharedState (SharedEvents.gs) sends the marks with every ?src=state answer, and doPost hands the
// "controllerMark" action to saveControllerMark. In the page, src/hooks/useSharedState.ts reads and sends them.
//
// Script Properties hold one entry per marked controller ("cm:<Omnia controller id>", under 100 bytes), a prefix the
// event clean-up never touches. CacheService only holds a copy, so the frequent polls do not use the Properties quota.

const CONTROLLER_MARK_PROPERTY_PREFIX = "cm:";
const CONTROLLER_MARKS_CACHE_KEY = "controller_marks";
const CONTROLLER_MARKS_CACHE_SECONDS = 3600;
const CONTROLLER_MARK_STATES = ["on", "off", "viewed"];

// Every mark as { "<controller id>": { state, userName, markedAt } }, for the polls (handleSharedState).
// The cached copy is rebuilt only under the lock: otherwise a poll that read the properties just before someone's
// click could save its older list over the new one. When the lock is busy the poll answers without caching.
function readControllerMarks() {
  const cached = readCache(CONTROLLER_MARKS_CACHE_KEY);
  if (cached !== null) return JSON.parse(cached);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(2000)) return readStoredControllerMarks();
  try {
    const marks = readStoredControllerMarks();
    writeCache(CONTROLLER_MARKS_CACHE_KEY, JSON.stringify(marks), CONTROLLER_MARKS_CACHE_SECONDS);
    return marks;
  } finally {
    lock.releaseLock();
  }
}

// The marks straight from Script Properties. An unreadable entry is skipped, never deleted.
function readStoredControllerMarks() {
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  const marks = {};
  Object.keys(allProperties)
    .filter((key) => key.indexOf(CONTROLLER_MARK_PROPERTY_PREFIX) === 0)
    .forEach((key) => {
      try { marks[key.slice(CONTROLLER_MARK_PROPERTY_PREFIX.length)] = JSON.parse(allProperties[key]); }
      catch (error) { console.warn("unreadable controller mark " + key + ": " + error.message); }
    });
  return marks;
}

// POST {"action":"controllerMark", controllerIdentifier, state, userName}: `state` null removes the mark.
// "viewed" is sent when someone opens a controller and never replaces a mark that is already there.
// Answers { controllerMarks, serverTime } with the whole list, or { error }.
function saveControllerMark(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!userName) return { error: "Ingresá tu nombre antes de marcar un controlador." };
  const controllerIdentifier = String(request.controllerIdentifier || "");
  const isKnownState = request.state === null || CONTROLLER_MARK_STATES.indexOf(request.state) !== -1;
  if (!isKnownState || !/^[\w-]{1,20}$/.test(controllerIdentifier)) return { error: "Marca de controlador inválida." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const marks = readStoredControllerMarks();
    const properties = PropertiesService.getScriptProperties();
    const propertyKey = CONTROLLER_MARK_PROPERTY_PREFIX + controllerIdentifier;
    if (request.state === null) {
      properties.deleteProperty(propertyKey);
      delete marks[controllerIdentifier];
    } else if (request.state !== "viewed" || !marks[controllerIdentifier]) {
      marks[controllerIdentifier] = { state: request.state, userName: userName, markedAt: Date.now() };
      properties.setProperty(propertyKey, JSON.stringify(marks[controllerIdentifier]));
    }
    writeCache(CONTROLLER_MARKS_CACHE_KEY, JSON.stringify(marks), CONTROLLER_MARKS_CACHE_SECONDS);
    return { controllerMarks: marks, serverTime: Date.now() };
  } finally {
    lock.releaseLock();
  }
}
