// The videos of accidents and stopped vehicles taken by the buses that passed by, in a database of the browser
// (IndexedDB), on disk. src/busCameras/useIncidentRecordings.ts saves the ones this computer records and the ones it
// gets from others, and deletes them after 12 hours.
//
// It is a database of its own, apart from the one of the open cameras (src/busCameras/recordingStore.ts), whose
// recordings are deleted when the camera is closed.

import type { LatitudeLongitude, TrackedEvent } from "../../shared/types";
import { incidentIdentifiersOf, isSamePlace } from "../waze/eventGroups";
import type { TrackPoint } from "./videoTrack";

const DATABASE_NAME: string = "incident-recordings";
const STORE_NAME: string = "recordings";

export const RECORDING_LIFETIME_MILLISECONDS: number = 12 * 60 * 60000;
export const MAXIMUM_RECORDINGS_PER_INCIDENT: number = 3;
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

// Whether a recording is of this incident, also when Waze sent it again as another report.
export function isRecordingOf(recording: IncidentRecording, incident: TrackedEvent): boolean {
  const identifiers: string[] = incidentIdentifiersOf(incident, incident.identifier);
  if (recording.incidentIdentifiers.some((identifier: string) => identifiers.includes(identifier))) return true;
  if (recording.kind !== incident.kind) return false;
  const points: LatitudeLongitude[] = [incident.coordinates, ...(incident.validatedCoordinates ? [incident.validatedCoordinates] : [])];
  return points.some((coordinates: LatitudeLongitude) => isSamePlace(recording, { coordinates, street: incident.street }));
}

export async function saveIncidentRecording(recording: IncidentRecording, contents: RecordingContents): Promise<void> {
  const storedRecording: StoredRecording = { ...recording, ...contents };
  await runOnStore("readwrite", (store: IDBObjectStore) => store.put(storedRecording));
}

export async function readRecordingContents(identifier: string): Promise<RecordingContents | null> {
  const stored: StoredRecording | undefined = await runOnStore<StoredRecording | undefined>("readonly", (store: IDBObjectStore) => store.get(identifier));
  return stored ? { video: stored.video, track: stored.track } : null;
}

export async function deleteIncidentRecording(identifier: string): Promise<void> {
  await runOnStore("readwrite", (store: IDBObjectStore) => store.delete(identifier));
}

// The recordings of this computer, newest first. The ones whose time is over are deleted here.
export async function listIncidentRecordings(): Promise<IncidentRecording[]> {
  // The videos stay on disk: what is read of each one is only a reference to it.
  const stored: StoredRecording[] = await runOnStore<StoredRecording[]>("readonly", (store: IDBObjectStore) => store.getAll());
  stored.sort((first: StoredRecording, second: StoredRecording) => second.startedAt - first.startedAt);
  const kept: IncidentRecording[] = [];
  let storedBytes: number = 0;
  for (const { video: _video, track: _track, ...recording } of stored) {
    storedBytes += recording.byteLength;
    if (Date.now() - recording.startedAt > RECORDING_LIFETIME_MILLISECONDS || storedBytes > MAXIMUM_STORED_BYTES) await deleteIncidentRecording(recording.identifier);
    else kept.push(recording);
  }
  return kept;
}
