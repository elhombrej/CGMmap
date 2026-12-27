// The videos of accidents and stopped vehicles taken by the buses that passed by, in a database of the browser
// (IndexedDB), on disk. src/busCameras/useIncidentRecordings.ts saves the ones this computer records and the ones it
// gets from others. They are deleted after 12 hours, and there are never more than three of an incident.
//
// It is a database of its own, apart from the one of the open cameras (src/busCameras/recordingStore.ts), whose
// recordings are deleted when the camera is closed.

import type { LatitudeLongitude, TrackedEvent } from "../../shared/types";
import { incidentIdentifiersOf, isSamePlace } from "../waze/eventGroups";
import { isOwnPoint } from "./ownPointIdentifier";
import type { TrackPoint } from "./videoTrack";

const DATABASE_NAME: string = "incident-recordings";
const STORE_NAME: string = "recordings";

const RECORDING_LIFETIME_MILLISECONDS: number = 12 * 60 * 60000;
export const MAXIMUM_RECORDINGS_PER_INCIDENT: number = 3;
// An incident that comes back at the same place after longer than this is another one, as in src/waze/eventGroups.ts.
const SAME_INCIDENT_MILLISECONDS: number = 3 * 60 * 60000;
// On a day with many incidents the oldest videos go before their time, so they never take more than this.
const MAXIMUM_STORED_BYTES: number = 2 * 1024 ** 3;

// What is known of a recording. The computers share this list (src/busCameras/recordingShare.ts).
export interface IncidentRecording {
  identifier: string;
  // The incident: every Waze report it had, and where it was. Waze often drops an incident and sends it again as a new
  // report, which is recognized by its place.
  incidentIdentifiers: string[];
  kind: TrackedEvent["kind"];
  coordinates: LatitudeLongitude;
  street: string;
  busIdentifier: string;
  // "COETC-0022"
  busLabel: string;
  // "409 → Hospital"
  route: string;
  startedAt: number;
  durationMilliseconds: number;
  byteLength: number;
  // The SHA-256 of the video: the same in every computer that has the same video.
  fingerprint: string;
}

// What is only read to play a recording.
export interface RecordingContents {
  video: Blob;
  // Where the bus was at each moment of the video.
  track: TrackPoint[];
}

interface StoredRecording extends IncidentRecording, RecordingContents {}

let openedDatabase: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  openedDatabase ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request: IDBOpenDBRequest = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { keyPath: "identifier" });
    request.onsuccess = () => {
      const database: IDBDatabase = request.result;
      // A later version of the page, in another tab, may need to change the database.
      database.onversionchange = () => {
        database.close();
        openedDatabase = null;
      };
      resolve(database);
    };
    request.onerror = () => reject(request.error);
  }).catch((error: unknown) => {
    openedDatabase = null;
    throw error;
  });
  return openedDatabase;
}

// Runs one operation and resolves when it is safely on disk, with the result of the request it returns.
async function runOnStore<Result>(mode: IDBTransactionMode, operation: (store: IDBObjectStore) => IDBRequest<Result>): Promise<Result> {
  const database: IDBDatabase = await openDatabase();
  return new Promise<Result>((resolve, reject) => {
    const transaction: IDBTransaction = database.transaction(STORE_NAME, mode);
    const request: IDBRequest<Result> = operation(transaction.objectStore(STORE_NAME));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () => reject(transaction.error);
  });
}

export async function findFingerprint(video: Blob): Promise<string> {
  const digest: ArrayBuffer = await crypto.subtle.digest("SHA-256", await video.arrayBuffer());
  return [...new Uint8Array(digest)].map((byte: number) => byte.toString(16).padStart(2, "0")).join("");
}

// Whether a recording is of a point that this operator added (src/busCameras/ownPoints.ts). It stays in this computer.
export function isOfOwnPoint(recording: IncidentRecording): boolean {
  return recording.incidentIdentifiers.some(isOwnPoint);
}

// Whether a recording is of this incident, also when Waze sent it again as another report.
export function isRecordingOf(recording: IncidentRecording, incident: TrackedEvent): boolean {
  const identifiers: string[] = incidentIdentifiersOf(incident, incident.identifier);
  if (recording.incidentIdentifiers.some((identifier: string) => identifiers.includes(identifier))) return true;
  // An operator's point is only itself, whatever happens near it.
  if (isOfOwnPoint(recording) || isOwnPoint(incident.identifier)) return false;
  const startedAt: number = Math.min(incident.publishedAt || incident.firstSeenAt, incident.firstSeenAt);
  if (recording.kind !== incident.kind || recording.startedAt < startedAt - SAME_INCIDENT_MILLISECONDS || recording.startedAt > incident.lastSeenAt + SAME_INCIDENT_MILLISECONDS) return false;
  const points: LatitudeLongitude[] = [incident.coordinates, ...(incident.validatedCoordinates ? [incident.validatedCoordinates] : [])];
  return points.some((coordinates: LatitudeLongitude) => isSamePlace(recording, { coordinates, street: incident.street }));
}

function areOfSameIncident(first: IncidentRecording, second: IncidentRecording): boolean {
  if (first.incidentIdentifiers.some((identifier: string) => second.incidentIdentifiers.includes(identifier))) return true;
  if (isOfOwnPoint(first) || isOfOwnPoint(second)) return false;
  return first.kind === second.kind && Math.abs(first.startedAt - second.startedAt) <= SAME_INCIDENT_MILLISECONDS && isSamePlace(first, second);
}

// Whether a recording adds something to the ones a computer already has. The ones it has always win: the same video is
// not taken again, and neither is one more of an incident that already has its three.
export function isRecordingMissing(recording: IncidentRecording, held: IncidentRecording[]): boolean {
  const isHeld: boolean = held.some((other: IncidentRecording) => other.identifier === recording.identifier || (Boolean(recording.fingerprint) && other.fingerprint === recording.fingerprint));
  return !isHeld && held.filter((other: IncidentRecording) => areOfSameIncident(other, recording)).length < MAXIMUM_RECORDINGS_PER_INCIDENT;
}

// Saves a recording unless the computer has no use for it (isRecordingMissing). It looks and saves in one step, so two
// tabs cannot save a fourth one between them.
export async function saveIncidentRecording(recording: IncidentRecording, contents: RecordingContents): Promise<boolean> {
  const storedRecording: StoredRecording = { ...recording, ...contents };
  let isSaved: boolean = false;
  await runOnStore<StoredRecording[]>("readwrite", (store: IDBObjectStore) => {
    const request: IDBRequest<StoredRecording[]> = store.getAll();
    request.onsuccess = () => {
      isSaved = isRecordingMissing(recording, request.result);
      if (isSaved) store.put(storedRecording);
    };
    return request;
  });
  return isSaved;
}

export async function readRecordingContents(identifier: string): Promise<RecordingContents | null> {
  const stored: StoredRecording | undefined = await runOnStore<StoredRecording | undefined>("readonly", (store: IDBObjectStore) => store.get(identifier));
  return stored ? { video: stored.video, track: stored.track } : null;
}

async function deleteIncidentRecording(identifier: string): Promise<void> {
  await runOnStore("readwrite", (store: IDBObjectStore) => store.delete(identifier));
}

// Deletes the videos of an operator's point that was removed.
export async function deleteRecordingsOf(pointIdentifier: string): Promise<void> {
  for (const recording of await listIncidentRecordings()) if (recording.incidentIdentifiers.includes(pointIdentifier)) await deleteIncidentRecording(recording.identifier);
}

// The recordings of this computer, newest first. The ones whose time is over are deleted here, and so is anything that
// goes over the limits.
export async function listIncidentRecordings(): Promise<IncidentRecording[]> {
  // The videos stay on disk: what is read of each one is only a reference to it.
  const stored: StoredRecording[] = await runOnStore<StoredRecording[]>("readonly", (store: IDBObjectStore) => store.getAll());
  const isExpired = (recording: IncidentRecording): boolean => Date.now() - recording.startedAt > RECORDING_LIFETIME_MILLISECONDS;
  // The first three of each incident are the ones that stay.
  const kept: IncidentRecording[] = [];
  stored
    .filter((recording: StoredRecording) => !isExpired(recording))
    .sort((first: StoredRecording, second: StoredRecording) => first.startedAt - second.startedAt)
    .forEach(({ video: _video, track: _track, ...recording }: StoredRecording) => {
      if (isRecordingMissing(recording, kept)) kept.push(recording);
    });
  kept.reverse();
  let storedBytes: number = 0;
  const listed: IncidentRecording[] = kept.filter((recording: IncidentRecording) => (storedBytes += recording.byteLength) <= MAXIMUM_STORED_BYTES);
  const listedIdentifiers: Set<string> = new Set(listed.map((recording: IncidentRecording) => recording.identifier));
  for (const { identifier } of stored) if (!listedIdentifiers.has(identifier)) await deleteIncidentRecording(identifier);
  return listed;
}
