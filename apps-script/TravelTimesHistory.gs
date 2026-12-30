// ---- History of the travel times, loaded by an operator from the workbook --------------------------------
// The "Configuración" tab of "Tiempos de viaje" (src/components/TravelTimesSettings.tsx) reads the workbook in the
// browser and sends only the averages, variations and limits the published minutes need (about 30 KB, see
// TravelTimeHistory in src/travelTimes/publishHistory.ts). Everyone's map uses the last one saved; without one, it uses
// the history published with the page.
//
// Script Properties hold it: a property is limited to 9 KB, so the text is split into "tth:<saved at>:<n>", and "tth"
// names the one in use. The pieces of a new history are written before "tth" changes, and the old ones are deleted
// after, so a failed save leaves the previous history in use. CacheService holds a copy of the answer.
//
// Router.gs routes ?src=tthistory here and doPost the "travelTimeHistory" action. Local development runs this same file
// (server/travelTimesHistory.ts).

const TT_HISTORY_PROPERTY = "tth";
const TT_HISTORY_CACHE_KEY = "tt_history";
const TT_HISTORY_PART_CHARACTERS = 8000;
const TT_HISTORY_MAXIMUM_CHARACTERS = 80000;
const TT_HISTORY_WEEKDAYS = ["Lunes", "Martes", "Miércoles", "Jueves", "Viernes"];

// GET ?src=tthistory -> the saved history as JSON, or "null".
function handleTravelTimesHistory() {
  const cached = readCache(TT_HISTORY_CACHE_KEY);
  if (cached !== null) return cached;
  // Under the lock, so a slow reader never puts an older copy back after a save.
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const text = readStoredTravelTimesHistory();
    writeCache(TT_HISTORY_CACHE_KEY, text, 21600);
    return text;
  } finally {
    lock.releaseLock();
  }
}

function readStoredTravelTimesHistory() {
  const properties = PropertiesService.getScriptProperties().getProperties();
  if (!properties[TT_HISTORY_PROPERTY]) return "null";
  const current = JSON.parse(properties[TT_HISTORY_PROPERTY]);
  let text = "";
  for (let index = 0; index < current.partCount; index++) {
    const part = properties[TT_HISTORY_PROPERTY + ":" + current.savedAt + ":" + index];
    if (part === undefined) throw new Error("travel times history: part " + index + " is missing");
    text += part;
  }
  return text;
}

// POST {"action":"travelTimeHistory", history, userName}: replaces the history for everyone. Answers {history} or {error}.
function saveTravelTimesHistory(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!userName) return { error: "Ingresá tu nombre antes de actualizar el histórico." };
  const history = cleanTravelTimesHistory(request.history);
  if (!history) return { error: "El histórico no tiene el formato esperado." };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    history.savedBy = userName;
    history.savedAt = Date.now();
    const text = JSON.stringify(history);
    if (text.length > TT_HISTORY_MAXIMUM_CHARACTERS) return { error: "El histórico es demasiado grande." };
    const prefix = TT_HISTORY_PROPERTY + ":" + history.savedAt + ":";
    const parts = {};
    let partCount = 0;
    for (let start = 0; start < text.length; start += TT_HISTORY_PART_CHARACTERS) parts[prefix + partCount++] = text.substring(start, start + TT_HISTORY_PART_CHARACTERS);
    let isSaved = false;
    try {
      properties.setProperties(parts);
      properties.setProperty(TT_HISTORY_PROPERTY, JSON.stringify({ savedAt: history.savedAt, partCount: partCount }));
      isSaved = true;
    } finally {
      // The pieces no longer in use: the previous history's, or the new one's when it could not be saved.
      properties.getKeys().forEach((key) => {
        if (key.indexOf(TT_HISTORY_PROPERTY + ":") === 0 && (key.indexOf(prefix) === 0) !== isSaved) properties.deleteProperty(key);
      });
    }
    writeCache(TT_HISTORY_CACHE_KEY, text, 21600);
    return { history: history };
  } finally {
    lock.releaseLock();
  }
}

// Keeps only the known fields, or answers null when something is missing or is not a number.
function cleanTravelTimesHistory(sent) {
  const isDay = (value) => /^\d{4}-\d{2}-\d{2}$/.test(String(value));
  const isNumber = (value) => typeof value === "number" && isFinite(value);
  if (!sent || !isDay(sent.from) || !isDay(sent.through) || !sent.limits || !sent.statistics) return null;
  const history = { from: sent.from, through: sent.through, limits: {}, statistics: {} };
  for (const code of TT_ROUTE_CODES) {
    const limits = sent.limits[code];
    const weekdays = sent.statistics[code];
    if (!Array.isArray(limits) || limits.length !== 2 || !limits.every(isNumber) || !weekdays) return null;
    history.limits[code] = limits;
    history.statistics[code] = {};
    for (const weekday of TT_HISTORY_WEEKDAYS) {
      const lists = weekdays[weekday];
      const isValid = Array.isArray(lists) && lists.length === 2 && lists.every((list) => Array.isArray(list) && list.length > 0 && list.length <= 96 && list.every((value) => value === null || isNumber(value)));
      if (!isValid || lists[0].length !== lists[1].length) return null;
      history.statistics[code][weekday] = lists;
    }
  }
  return history;
}
