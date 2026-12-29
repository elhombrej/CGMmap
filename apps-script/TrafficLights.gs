// Traffic-light reports ("semáforos") from the public intake sheet, for the map's "Semáforos" layer and its
// notifications (src/trafficLights/useTrafficLightReports.ts polls ?src=semaforos every 30 seconds).
//
// The sheet is read as CSV through its public export link, so no extra permission is needed. Only the last
// TL_DAYS days are returned, and the reporter's phone number is never sent, because this web app is public.
// Placing the typed "Ubicación" on the map happens in the browser (src/trafficLights/placeValidation.ts):
// the address service (IDE Uruguay) does not answer requests coming from Google's servers.

const TL_SHEET_ID = "1xi3EnM3cn1gVgeW-dErr05r7ayNTgDb7l-jRSnp49-Q";
const TL_SHEET_GID = "0";
const TL_DAYS = 7;
// Short, so a row answered in the sheet leaves the map within a minute (the map asks every 30 seconds).
const TL_CACHE_SECONDS = 25;
const TL_MARKS_PROPERTY = "tl_marks";
const TL_MAXIMUM_MARKS = 70;

// Column positions in the sheet (A = 0). Column D (phone) is deliberately not read.
const TL_COLUMNS = { date: 1, time: 2, location: 4, reason: 5, entryType: 6, status: 7, notifiedBy: 8 };

// ?src=semaforos -> { generatedAt, sheetId, sheetGid, reports: [...] }, newest first. `row` is the sheet row
// number (1-based), so the map can link straight to the cell.
function handleTrafficLights() {
  // The marks are added after the cache, so a decision shows on the very next poll.
  const body = readTrafficLightSheet();
  return body.slice(0, -1) + ',"marks":' + (PropertiesService.getScriptProperties().getProperty(TL_MARKS_PROPERTY) || "{}") + "}";
}

// POST {"action":"trafficLightMark", keys, state, userName}: an operator's "solved" / "removed" / "seen" decision.
// Kept in one Script Property (limit 9 KB), so only the newest decisions of the days the sheet shows survive.
function saveTrafficLightMarks(request) {
  const userName = String(request.userName || "").trim().slice(0, 40);
  if (["solved", "hidden", "open", "auto", "seen"].indexOf(request.state) === -1 || !Array.isArray(request.keys)) return { error: "unknown mark" };
  const keys = request.keys.slice(0, 50).map((key) => String(key)).filter((key) => /^[\w=-]{1,32}$/.test(key));
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const properties = PropertiesService.getScriptProperties();
    const marks = JSON.parse(properties.getProperty(TL_MARKS_PROPERTY) || "{}");
    const now = Date.now();
    keys.forEach((key) => { marks[key] = { state: request.state, at: now, by: userName }; });
    const kept = {};
    Object.keys(marks)
      .filter((key) => now - marks[key].at < (TL_DAYS + 1) * 24 * 3600000)
      .sort((first, second) => marks[second].at - marks[first].at)
      .slice(0, TL_MAXIMUM_MARKS)
      .forEach((key) => { kept[key] = marks[key]; });
    properties.setProperty(TL_MARKS_PROPERTY, JSON.stringify(kept));
    return { marks: kept };
  } finally {
    lock.releaseLock();
  }
}

// The sheet's reports as JSON text, cached for TL_CACHE_SECONDS.
function readTrafficLightSheet() {
  const cached = readCache("semaforos");
  if (cached) return cached;
  const response = UrlFetchApp.fetch("https://docs.google.com/spreadsheets/d/" + TL_SHEET_ID + "/export?format=csv&gid=" + TL_SHEET_GID, { muteHttpExceptions: true });
  if (response.getResponseCode() !== 200) throw new Error("planilla de semáforos HTTP " + response.getResponseCode());
  const rows = Utilities.parseCsv(response.getContentText());
  const oldest = Date.now() - TL_DAYS * 24 * 3600000;
  // A date more than a day ahead is a typo in the sheet (for example 2027 for 2026): skipped.
  const newest = Date.now() + 24 * 3600000;
  const reports = [];
  rows.forEach((row, rowIndex) => {
    const reportedAt = parseSheetDateTime(row[TL_COLUMNS.date], row[TL_COLUMNS.time]);
    if (!reportedAt || reportedAt < oldest || reportedAt > newest) return;
    const locationText = String(row[TL_COLUMNS.location] || "").trim();
    const reason = String(row[TL_COLUMNS.reason] || "").trim();
    const status = String(row[TL_COLUMNS.status] || "").trim();
    reports.push({
      // Stable identity for "already notified": the row's content, not its position (rows can be inserted).
      key: Utilities.base64EncodeWebSafe(Utilities.computeDigest(Utilities.DigestAlgorithm.MD5, [row[TL_COLUMNS.date], row[TL_COLUMNS.time], locationText, reason].join("|"))).slice(0, 16),
      row: rowIndex + 1,
      reportedAt,
      locationText,
      reason,
      entryType: String(row[TL_COLUMNS.entryType] || "").trim(),
      // As typed, "-" included: the map shows only the rows with this cell empty.
      status,
      notifiedBy: String(row[TL_COLUMNS.notifiedBy] || "").trim(),
    });
  });
  reports.sort((first, second) => second.reportedAt - first.reportedAt);
  const text = JSON.stringify({ generatedAt: Date.now(), sheetId: TL_SHEET_ID, sheetGid: TL_SHEET_GID, reports });
  writeCache("semaforos", text, TL_CACHE_SECONDS);
  return text;
}

// "06/12/2026" + "10:20" (Montevideo time) -> epoch milliseconds, or 0 when the row has no real date.
function parseSheetDateTime(dateText, timeText) {
  const dateMatch = String(dateText || "").trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!dateMatch) return 0;
  const timeMatch = String(timeText || "").trim().match(/^(\d{1,2}):(\d{2})/);
  const hours = timeMatch ? Number(timeMatch[1]) : 0;
  const minutes = timeMatch ? Number(timeMatch[2]) : 0;
  // Uruguay is UTC-3 all year.
  return Date.UTC(Number(dateMatch[3]), Number(dateMatch[2]) - 1, Number(dateMatch[1]), hours + 3, minutes);
}
