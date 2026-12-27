// ---- Controller marks: "Encendido" / "Apagado" set by the operators on the Omnia controllers ----------------
// The React map (src/hooks/useSharedState.ts) receives every mark inside ?src=state and sends changes with
// POST {"action":"controllerMark"}, which doPost in SharedEvents.gs hands to saveControllerMark below.
//
// Unlike the Waze events of SharedEvents.gs, a mark never expires: it stays until an operator changes or removes it.
// Storage: one Script Property per marked controller ("cm:<Omnia id>"), which is the truth, and a CacheService copy
// of the whole list, so the 5-second polls do not use the Properties read quota.

const CONTROLLER_MARK_PROPERTY_PREFIX = "cm:";
const CONTROLLER_MARKS_CACHE_KEY = "controller_marks";
// Only how long the copy lives; when it expires it is rebuilt from Script Properties.
const CONTROLLER_MARKS_CACHE_SECONDS = 600;
// Only the newest names are kept: marks are permanent, so their size must stay small (500 KB for the whole project).
const MAXIMUM_VIEWERS_PER_CONTROLLER = 5;

// Every mark by Omnia controller id: { "14003": { status, userName, markedAt, viewers } }. Called by
// handleSharedState (SharedEvents.gs) on each poll. The copy is only written while holding the lock saveControllerMark
// also takes; otherwise a poll that read the properties just before a save could put the older list back.
function readControllerMarks() {
  const cached = readCache(CONTROLLER_MARKS_CACHE_KEY);
  if (cached !== null) return JSON.parse(cached);
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return loadControllerMarks();
  try {
    return rebuildControllerMarksCopy();
  } finally {
    lock.releaseLock();
  }
}

// Reads every mark from Script Properties and replaces the cached copy. Only call it while holding the script lock.
function rebuildControllerMarksCopy() {
  const marks = loadControllerMarks();
  writeCache(CONTROLLER_MARKS_CACHE_KEY, JSON.stringify(marks), CONTROLLER_MARKS_CACHE_SECONDS);
  return marks;
}

function loadControllerMarks() {
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  const marks = {};
  Object.keys(allProperties)
    .filter((key) => key.indexOf(CONTROLLER_MARK_PROPERTY_PREFIX) === 0)
    .forEach((key) => {
      try { marks[key.slice(CONTROLLER_MARK_PROPERTY_PREFIX.length)] = JSON.parse(allProperties[key]); }
      catch (error) { console.warn("unreadable controller mark " + key); }
    });
  return marks;
}

// POST {"action":"controllerMark", controllerIdentifier, change, userName}. `change` is "on" (green ring), "off" (red
// ring), "view" (someone opened the popup: light blue ring) or "clear" (removes everything).
function saveControllerMark(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!userName) return { error: "Ingresá tu nombre antes de marcar un controlador." };
  const identifier = String(request.controllerIdentifier || "");
  if (!/^[\w.-]{1,32}$/.test(identifier)) return { error: "Controlador inválido." };
  if (["on", "off", "view", "clear"].indexOf(request.change) === -1) return { error: "unknown mark" };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const propertyKey = CONTROLLER_MARK_PROPERTY_PREFIX + identifier;
    // The mark is read from its property, not from the cached list, which may be a few minutes behind.
    const mark = JSON.parse(properties.getProperty(propertyKey) || "null") || { status: null, userName: "", markedAt: 0, viewers: [] };
    if (request.change === "clear") {
      properties.deleteProperty(propertyKey);
    } else {
      if (request.change === "view") {
        if (!mark.viewers.some((viewer) => viewer.userName === userName)) {
          mark.viewers = mark.viewers.concat([{ userName: userName, viewedAt: Date.now() }]).slice(-MAXIMUM_VIEWERS_PER_CONTROLLER);
        }
      } else {
        mark.status = request.change;
        mark.userName = userName;
        mark.markedAt = Date.now();
      }
      properties.setProperty(propertyKey, JSON.stringify(mark));
    }
    return { controllerMarks: rebuildControllerMarksCopy(), serverTime: Date.now() };
  } finally {
    lock.releaseLock();
  }
}
