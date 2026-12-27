// Shares the recordings of incidents between the computers that have the map open. Each video stays in the browser
// that recorded it (src/busCameras/incidentRecordingStore.ts); nothing is kept here. This file only holds, in
// CacheService:
//   - the list of recordings and which computers have each one, renewed by those computers every half minute,
//   - which computer is recording each incident, so that two do not record the same bus,
//   - for a few minutes, the pieces of a video on its way from one computer to another.
//
// Every computer gets by itself the videos it does not have, so all of them can be watched everywhere. To get one, it
// asks for it (recordingAsk). The next time one that has it calls recordingSync, it is told
// to send it, and it uploads the pieces (recordingUpload). The first one then downloads them (recordingDownload).
// doPost (SharedEvents.gs) calls these after checking the sign-in token. The page's side is src/busCameras/recordingShare.ts.

const RECORDING_LIST_CACHE_KEY = "recordings";
const RECORDING_LIST_SECONDS = 21600;   // CacheService keeps nothing longer than 6 hours; every sync renews it
const RECORDING_LIFETIME_MS = 12 * 60 * 60 * 1000;
const RECORDING_CLAIM_MS = 8 * 60 * 1000;
// A computer that has not called for this long is taken for closed. Browsers slow a hidden page down to a call a minute.
const RECORDING_HOLDER_MS = 150 * 1000;
const RECORDING_TRANSFER_SECONDS = 300;
// CacheService drops entries over 1000, and the other features need theirs. This is how many pieces, of all the videos
// on their way, are there at once.
const RECORDING_MAXIMUM_STORED_PARTS = 600;
const RECORDING_MAXIMUM_PARTS = 300;
const RECORDING_PART_CHARACTERS = 95000;
const RECORDING_PARTS_PER_REQUEST = 20;
// What each piece carries of the video (PART_BYTES in recordingShare.ts).
const RECORDING_PART_BYTES = 71250;
const RECORDING_SEND_RETRY_MS = 60 * 1000;

function readRecordingList() {
  return JSON.parse(readCache(RECORDING_LIST_CACHE_KEY) || '{"recordings":{},"claims":{},"wanted":{}}');
}

// Runs a change of the list with nobody else changing it, and saves the result.
function changeRecordingList(change) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { error: "ocupado" };
  try {
    const now = Date.now();
    const list = readRecordingList();
    for (const id in list.recordings) if (now - list.recordings[id].startedAt > RECORDING_LIFETIME_MS) delete list.recordings[id];
    for (const key in list.claims) if (now - list.claims[key].at > RECORDING_CLAIM_MS) delete list.claims[key];
    for (const id in list.wanted) if (now - list.wanted[id].at > RECORDING_TRANSFER_SECONDS * 1000 || !list.recordings[id]) delete list.wanted[id];
    const answer = change(list, now);
    writeCache(RECORDING_LIST_CACHE_KEY, JSON.stringify(list), RECORDING_LIST_SECONDS);
    return answer;
  } finally {
    lock.releaseLock();
  }
}

function recordingId(value) {
  const id = String(value || "");
  if (!/^[a-z0-9-]{8,60}$/i.test(id)) throw new Error("Grabación inválida.");
  return id;
}

function recordingPartKey(id, index) { return "recording:" + id + ":" + index; }

// Only the known fields, with limits, because every computer receives them.
function cleanRecording(recording) {
  const text = function (value, length) { return String(value === undefined || value === null ? "" : value).slice(0, length); };
  return {
    identifier: recordingId(recording.identifier),
    kind: recording.kind === "accident" ? "accident" : "stopped",
    street: text(recording.street, 80),
    coordinates: [Number(recording.coordinates[0]) || 0, Number(recording.coordinates[1]) || 0],
    incidentIdentifiers: (recording.incidentIdentifiers || []).slice(0, 10).map(function (identifier) { return text(identifier, 60); }),
    busIdentifier: text(recording.busIdentifier, 40),
    busLabel: text(recording.busLabel, 40),
    route: text(recording.route, 80),
    startedAt: Number(recording.startedAt) || 0,
    durationMilliseconds: Number(recording.durationMilliseconds) || 0,
    byteLength: Number(recording.byteLength) || 0,
    fingerprint: text(recording.fingerprint, 64),
  };
}

// POST {"action":"recordingSync", computer, held: [recordings this computer has]}
// Answers {recordings: [… with isAvailable], toSend: [ids that another computer waits for]}.
function syncRecordings(request) {
  const computer = String(request.computer || "").slice(0, 40);
  return changeRecordingList(function (list, now) {
    const heldIds = {};
    (Array.isArray(request.held) ? request.held : []).slice(0, 200).forEach(function (sent) {
      const recording = cleanRecording(sent);
      if (now - recording.startedAt > RECORDING_LIFETIME_MS) return;
      heldIds[recording.identifier] = true;
      const holders = (list.recordings[recording.identifier] || {}).holders || {};
      holders[computer] = now;
      for (const name in holders) if (now - holders[name] > RECORDING_HOLDER_MS) delete holders[name];
      list.recordings[recording.identifier] = Object.assign(recording, { holders: holders });
    });
    const isSending = function (transfer) { return transfer.parts > 0 || now - (transfer.sentAt || 0) < RECORDING_SEND_RETRY_MS; };
    const countParts = function (id) { return Math.ceil(list.recordings[id].byteLength / RECORDING_PART_BYTES) + 1; };
    let storedParts = 0;
    for (const id in list.wanted) if (isSending(list.wanted[id])) storedParts += countParts(id);
    const toSend = [];
    for (const id in list.wanted) {
      // One at a time for each computer, and a few in all.
      if (toSend.length || !heldIds[id] || isSending(list.wanted[id]) || storedParts + countParts(id) > RECORDING_MAXIMUM_STORED_PARTS) continue;
      list.wanted[id].sentAt = now;
      storedParts += countParts(id);
      toSend.push(id);
    }
    const recordings = Object.keys(list.recordings).map(function (id) {
      const recording = Object.assign({}, list.recordings[id]);
      recording.isAvailable = Object.keys(recording.holders).some(function (name) { return now - recording.holders[name] <= RECORDING_HOLDER_MS; });
      delete recording.holders;
      return recording;
    });
    return { recordings: recordings, toSend: toSend };
  });
}

// POST {"action":"recordingClaim", computer, incidentIdentifiers}: whether this computer may record that incident now.
// An incident may be several Waze reports, and each computer may know different ones: one in common is enough.
function claimRecording(request) {
  const computer = String(request.computer || "").slice(0, 40);
  const keys = (Array.isArray(request.incidentIdentifiers) ? request.incidentIdentifiers : []).slice(0, 10).map(function (identifier) { return String(identifier).slice(0, 60); });
  return changeRecordingList(function (list, now) {
    if (keys.some(function (key) { return list.claims[key] && list.claims[key].computer !== computer; })) return { isGranted: false };
    keys.forEach(function (key) { list.claims[key] = { computer: computer, at: now }; });
    return { isGranted: true };
  });
}

// POST {"action":"recordingAsk", identifiers}: answers {parts: {identifier: how many there are to download}}, 0 while a
// recording is not here yet. Several at once, because the computer that has one of them may have been closed.
function askForRecordings(request) {
  const ids = (Array.isArray(request.identifiers) ? request.identifiers : []).slice(0, 10).map(recordingId);
  return changeRecordingList(function (list, now) {
    const parts = {};
    ids.forEach(function (id) {
      if (!list.recordings[id]) return;
      if (!list.wanted[id]) list.wanted[id] = { at: now, sentAt: 0, parts: 0 };
      parts[id] = list.wanted[id].parts;
    });
    return { parts: parts };
  });
}

// POST {"action":"recordingUpload", identifier, first, total, parts: ["base64…"]}: some pieces, in order.
function uploadRecording(request) {
  const id = recordingId(request.identifier);
  const first = Number(request.first), total = Number(request.total);
  const parts = Array.isArray(request.parts) ? request.parts : [];
  if (!(total > 0 && total <= RECORDING_MAXIMUM_PARTS && first >= 0 && first + parts.length <= total && parts.length && parts.length <= RECORDING_PARTS_PER_REQUEST)) return { error: "Grabación demasiado larga." };
  if (!readRecordingList().wanted[id]) return { error: "Nadie espera esa grabación." };
  const entries = {};
  parts.forEach(function (part, index) { entries[recordingPartKey(id, first + index)] = String(part).slice(0, RECORDING_PART_CHARACTERS); });
  CacheService.getScriptCache().putAll(entries, RECORDING_TRANSFER_SECONDS);
  const isLast = first + parts.length === total;
  return changeRecordingList(function (list, now) {
    if (list.wanted[id]) {
      list.wanted[id].sentAt = now;
      if (isLast) { list.wanted[id].parts = total; list.wanted[id].at = now; }
    }
    return { saved: parts.length };
  });
}

// POST {"action":"recordingDownload", identifier, first, total}: answers {parts: ["base64…"]}.
// They stay until they expire, because more than one computer may be downloading them.
function downloadRecording(request) {
  const id = recordingId(request.identifier);
  const keys = [];
  for (let index = Number(request.first) || 0; index < Math.min(Number(request.total) || 0, RECORDING_MAXIMUM_PARTS) && keys.length < RECORDING_PARTS_PER_REQUEST; index++) keys.push(recordingPartKey(id, index));
  const found = CacheService.getScriptCache().getAll(keys);
  if (!keys.length || keys.some(function (key) { return found[key] === undefined; })) {
    // Some were dropped: the next request starts over.
    changeRecordingList(function (list) { delete list.wanted[id]; return {}; });
    return { error: "La grabación no llegó completa. Probá de nuevo." };
  }
  return { parts: keys.map(function (key) { return found[key]; }) };
}
