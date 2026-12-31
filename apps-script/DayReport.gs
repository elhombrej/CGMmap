// ---- The day behind the "Reporte de tránsito" document (src/components/ReportDocument.tsx) ----------------
// The shared events (SharedEvents.gs) are forgotten a little over three hours after they leave Waze, and Omnia only says
// how each controller is now. The document needs the whole day, so this file keeps, until the day ends:
//   events       accidents and stopped vehicles that an operator opened or marked
//   controllers  the ones Omnia reported off or flashing, told by the browsers that can read Omnia
//   edits        what the operators changed in the document: one shared copy, one entry per row, so two operators
//                editing different rows never undo each other
//
// One Script Property per entry, "dr:<day>:<e|c|x>:<key>", a prefix no other clean-up touches; the entries of earlier
// days are deleted with the first one read or written on a new day. CacheService holds a copy of the whole day. It is
// written only under the lock, so a slow reader never puts an older copy back.
//
// handleSharedState calls syncDayReportEvents with every ?src=state poll; Router.gs routes ?src=dayreport here and doPost
// the "dayReportControllers" and "dayReportEdit" actions. Local development runs this same file (server/dayReport.ts).

const DAY_REPORT_PREFIX = "dr:";
const DAY_REPORT_CACHE_KEY = "day_report";
const DAY_REPORT_SYNCED_AT_CACHE_KEY = "day_report_synced_at";
const DAY_REPORT_GROUPS = { e: "events", c: "controllers", x: "edits" };
const DAY_REPORT_MAXIMUM_ENTRIES = 200;   // per group
const DAY_REPORT_SECTIONS = ["trafficLights", "accidents", "observations", "travelTimes"];
const DAY_REPORT_EDIT_STATES = ["added", "removed", "edited"];

// GET ?src=dayreport -> { day, events, controllers, edits, serverTime }, each group by key.
function handleDayReport() {
  try { syncDayReportEvents(readSharedEvents(), 8000); } catch (error) { console.warn("day report sync failed: " + error.message); }
  return dayReportAnswer(readDayReport());
}

function dayReportAnswer(report) {
  return { day: report.day, events: report.events, controllers: report.controllers, edits: report.edits, serverTime: Date.now() };
}

function readDayReport() {
  const cached = readCache(DAY_REPORT_CACHE_KEY);
  const report = cached === null ? null : JSON.parse(cached);
  return report && report.day === localToday() ? report : readStoredDayReport().report;
}

// The day straight from Script Properties, and the keys left from earlier days.
function readStoredDayReport() {
  const report = { day: localToday(), events: {}, controllers: {}, edits: {} };
  const staleKeys = [];
  const todayPrefix = DAY_REPORT_PREFIX + report.day + ":";
  const allProperties = PropertiesService.getScriptProperties().getProperties();
  Object.keys(allProperties).filter((key) => key.indexOf(DAY_REPORT_PREFIX) === 0).forEach((key) => {
    if (key.indexOf(todayPrefix) !== 0) return staleKeys.push(key);
    const group = DAY_REPORT_GROUPS[key.charAt(todayPrefix.length)];
    try { report[group][key.slice(todayPrefix.length + 2)] = JSON.parse(allProperties[key]); }
    catch (error) { console.warn("unreadable day report entry " + key + ": " + error.message); }
  });
  return { report: report, staleKeys: staleKeys };
}

// Runs `change(report, put, remove)` under the lock and stores only what it put or removed. Answers the updated day, or
// null when the lock is busy for longer than `waitMilliseconds`.
function changeDayReport(waitMilliseconds, change) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(waitMilliseconds)) return null;
  try {
    const properties = PropertiesService.getScriptProperties();
    const cached = readCache(DAY_REPORT_CACHE_KEY);
    let report = cached === null ? null : JSON.parse(cached);
    if (!report || report.day !== localToday()) {
      const stored = readStoredDayReport();
      stored.staleKeys.forEach((key) => properties.deleteProperty(key));
      report = stored.report;
    }
    const written = {};
    const propertyKey = (letter, key) => DAY_REPORT_PREFIX + report.day + ":" + letter + ":" + key;
    const put = (letter, key, value) => {
      const group = report[DAY_REPORT_GROUPS[letter]];
      if (!group[key] && Object.keys(group).length >= DAY_REPORT_MAXIMUM_ENTRIES) return false;
      if (JSON.stringify(group[key]) !== JSON.stringify(value)) {
        group[key] = value;
        written[propertyKey(letter, key)] = JSON.stringify(value);
      }
      return true;
    };
    const remove = (letter, key) => {
      delete report[DAY_REPORT_GROUPS[letter]][key];
      properties.deleteProperty(propertyKey(letter, key));
    };
    change(report, put, remove);
    if (Object.keys(written).length) properties.setProperties(written);
    writeCache(DAY_REPORT_CACHE_KEY, JSON.stringify(report), 21600);
    return report;
  } finally {
    lock.releaseLock();
  }
}

// Copies into the day the events that an operator opened or marked today. At most once per `maximumAgeMilliseconds`.
function syncDayReportEvents(events, maximumAgeMilliseconds) {
  const cache = CacheService.getScriptCache();
  const now = Date.now();
  if (now - Number(cache.get(DAY_REPORT_SYNCED_AT_CACHE_KEY) || 0) < maximumAgeMilliseconds) return;
  cache.put(DAY_REPORT_SYNCED_AT_CACHE_KEY, String(now), 600);
  const dayStart = Date.parse(localToday() + "T00:00:00Z") - TT_OFFSET_MINUTES * 60000;
  const known = readDayReport().events;
  const changed = {};
  events.forEach((item) => {
    const viewers = item.viewers || [];
    const isFromToday = (item.review && item.review.reviewedAt >= dayStart) || viewers.some((viewer) => viewer.viewedAt >= dayStart);
    if (!isFromToday && !known[item.identifier]) return;
    const comments = item.comments || [];
    const previous = known[item.identifier];
    const entry = {
      // The operator's kind over Waze's ("changeKind" in SharedEvents.gs).
      kind: item.correctedKind || item.kind,
      label: item.correctedKind && item.correctedKind !== item.kind ? (item.correctedKind === "accident" ? "Accidente" : "Vehículo detenido") : item.label,
      street: item.street, description: String(item.description || "").slice(0, 120),
      coordinates: item.validatedCoordinates || item.coordinates,
      // Kept once known: an older version of the script, still in use on the other deployment, stores events without it.
      heading: typeof item.heading === "number" ? item.heading : previous && typeof previous.heading === "number" ? previous.heading : null,
      startedAt: item.publishedAt || item.firstSeenAt, endedAt: item.solvedAt || item.endedAt || null, isSolved: Boolean(item.solvedAt),
      review: item.review || null, openedBy: viewers.length ? viewers[0].userName : "",
      comment: comments.length ? comments[comments.length - 1].text : ""
    };
    if (JSON.stringify(previous) !== JSON.stringify(entry)) changed[item.identifier] = entry;
  });
  // An event forgotten before its end was noted (no page was open meanwhile) ended too.
  const present = {};
  events.forEach((item) => { present[item.identifier] = true; });
  Object.keys(known).forEach((identifier) => {
    if (!present[identifier] && !known[identifier].endedAt) changed[identifier] = Object.assign({}, known[identifier], { endedAt: now });
  });
  if (!Object.keys(changed).length) return;
  const saved = changeDayReport(3000, (report, put) => { Object.keys(changed).forEach((key) => put("e", key, changed[key])); });
  if (!saved) cache.remove(DAY_REPORT_SYNCED_AT_CACHE_KEY);   // busy: the next poll tries again
}

// POST {"action":"dayReportControllers", controllers:[{ identifier, number, corner, status, since }]}: every controller
// that is off or flashing now. The ones known as down and missing from the list came back: they get `until`.
function saveDayReportControllers(request) {
  if (!Array.isArray(request.controllers)) return { error: "Lista de controladores inválida." };
  const now = Date.now();
  const down = {};
  request.controllers.slice(0, DAY_REPORT_MAXIMUM_ENTRIES).forEach((item) => {
    const identifier = String((item && item.identifier) || "");
    if (/^[\w-]{1,20}$/.test(identifier)) down[identifier] = item;
  });
  const report = changeDayReport(5000, (current, put) => {
    Object.keys(down).forEach((identifier) => {
      const item = down[identifier];
      const known = current.controllers[identifier];
      const reportedSince = Number(item.since);
      // A second failure of the day replaces the first one.
      const since = known && !known.until ? known.since : reportedSince > 0 && reportedSince <= now ? reportedSince : now;
      put("c", identifier, { number: String(item.number || "").slice(0, 20), corner: String(item.corner || "").slice(0, 120), status: String(item.status || "").slice(0, 40), since: since, until: null });
    });
    Object.keys(current.controllers).forEach((identifier) => {
      const known = current.controllers[identifier];
      if (!down[identifier] && !known.until) put("c", identifier, Object.assign({}, known, { until: now }));
    });
  });
  return report ? { saved: true } : { error: "El servidor está ocupado." };
}

// POST {"action":"dayReportEdit", day, key, edit, userName}: one row of the document changed. `edit` is
// { state, section, place, detail } (place and detail only when an operator wrote them), or null to forget the change.
function saveDayReportEdit(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (!userName) return { error: "Ingresá tu nombre antes de cambiar el reporte." };
  const key = String(request.key || "");
  const edit = request.edit;
  const isValidEdit = !edit || (DAY_REPORT_EDIT_STATES.indexOf(edit.state) !== -1 && DAY_REPORT_SECTIONS.indexOf(edit.section) !== -1);
  if (!/^[\w:.,-]{1,90}$/.test(key) || !isValidEdit) return { error: "Cambio inválido." };
  // A page left open since yesterday must not write its rows into today's document.
  if (request.day !== localToday()) return { error: "Empezó un día nuevo: el reporte se actualiza solo." };
  let isStored = true;
  const report = changeDayReport(10000, (current, put, remove) => {
    if (!edit) return remove("x", key);
    const stored = { state: edit.state, section: edit.section };
    if (typeof edit.place === "string") stored.place = edit.place.slice(0, 300);
    if (typeof edit.detail === "string") stored.detail = edit.detail.slice(0, 200);
    stored.userName = userName;
    stored.editedAt = Date.now();
    isStored = put("x", key, stored);
  });
  if (!report) return { error: "El servidor está ocupado; probá de nuevo." };
  return isStored ? dayReportAnswer(report) : { error: "El reporte ya tiene demasiados cambios." };
}
