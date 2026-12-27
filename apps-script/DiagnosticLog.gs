// The dev site's log: what the page tried and what it was answered, so a problem that only happens inside the CGM
// network can be studied from outside it. Only the dev site writes here (src/diagnosticLog.ts in the page), and the
// page removes passwords, keys and tokens before sending. doPost in SharedEvents.gs calls both functions below.
//
// The log lives in CacheService, so nothing is kept for good: it disappears 6 hours after the last entry.

const DIAGNOSTIC_LOG_CACHE_KEY = "diagnostic-log";
const DIAGNOSTIC_LOG_SECONDS = 6 * 60 * 60;
// One cache value holds at most 100 KB; the oldest entries are dropped to stay well under it.
const DIAGNOSTIC_LOG_MAXIMUM_CHARACTERS = 45000;
const DIAGNOSTIC_ENTRY_MAXIMUM_CHARACTERS = 1500;
// SHA-256 of the key that reads the log. The key itself is 64 random characters and is not in this repository, so
// the log is not public although this code is. To replace it, put the SHA-256 of a new random key here.
const DIAGNOSTIC_LOG_READ_KEY_HASH = "893fa31f755463d95264b1bb2be06e5259cfdfa2986281867c7b5d46ea28ac58";

// POST {"action":"diagnosticLog", entries: ["…"], token}: adds lines to the log. doPost already checked the token.
function handleDiagnosticLog(request) {
  const newEntries = (Array.isArray(request.entries) ? request.entries : []).slice(0, 100)
    .map(function (entry) { return String(entry).slice(0, DIAGNOSTIC_ENTRY_MAXIMUM_CHARACTERS); });
  // Two tabs may write at once; the lock keeps one from erasing the other's lines.
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(3000)) return { error: "ocupado" };
  try {
    const entries = readDiagnosticEntries().concat(newEntries);
    while (entries.length && JSON.stringify(entries).length > DIAGNOSTIC_LOG_MAXIMUM_CHARACTERS) entries.splice(0, Math.ceil(entries.length / 10));
    CacheService.getScriptCache().put(DIAGNOSTIC_LOG_CACHE_KEY, JSON.stringify(entries), DIAGNOSTIC_LOG_SECONDS);
    return { saved: newEntries.length };
  } finally {
    lock.releaseLock();
  }
}

// POST {"action":"readDiagnosticLog", readKey}: answers the log to whoever has the key. It needs no sign-in token.
function handleReadDiagnosticLog(request) {
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(request.readKey || ""), Utilities.Charset.UTF_8);
  const hash = digest.map(function (byte) { return ("0" + (byte & 0xff).toString(16)).slice(-2); }).join("");
  if (!safeEquals(hash, DIAGNOSTIC_LOG_READ_KEY_HASH)) return { error: AUTH_ERROR_TEXT };
  return { entries: readDiagnosticEntries() };
}

function readDiagnosticEntries() {
  return JSON.parse(CacheService.getScriptCache().get(DIAGNOSTIC_LOG_CACHE_KEY) || "[]");
}
