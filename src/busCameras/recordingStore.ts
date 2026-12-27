// The recordings of the open bus cameras, in the browser's database (IndexedDB), which is on disk: hours of video would
// not fit in memory. A recording is a row of short pieces. src/busCameras/cameraRecorder.ts writes them,
// src/busCameras/recordingFile.ts turns them into a video file, and src/App.tsx has the ones of closed cameras deleted.

import type { VideoFrame } from "./flvVideoFrames";

const DATABASE_NAME: string = "bus-camera-recordings";
const STORE_NAME: string = "pieces";
const INDEX_NAME: string = "byCamera";
// Older video is deleted while the camera keeps recording, so the disk does not fill up.
export const LONGEST_RECORDING_MILLISECONDS: number = 60 * 60000;

export interface RecordedFrame {
  isKey: boolean;
  // Milliseconds since 1970, on this computer's clock.
  decodedAt: number;
  shownDelay: number;
  length: number;
}

export interface RecordingPiece {
  camera: string;
  startedAt: number;
  codec: VideoFrame["codec"];
  description: Uint8Array;
  width: number;
  height: number;
  frames: RecordedFrame[];
  // The frames, one after another.
  data: Uint8Array;
}

export function cameraKeyOf(busIdentifier: string, channel: number): string {
  return `${busIdentifier}|${channel}`;
}

let openedDatabase: Promise<IDBDatabase> | null = null;

function openDatabase(): Promise<IDBDatabase> {
  openedDatabase ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request: IDBOpenDBRequest = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE_NAME, { autoIncrement: true }).createIndex(INDEX_NAME, ["camera", "startedAt"]);
    request.onsuccess = () => resolve(request.result);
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

function rangeOf(camera: string, from: number, isFromIncluded: boolean = true): IDBKeyRange {
  return IDBKeyRange.bound([camera, from], [camera, Infinity], !isFromIncluded);
}

export async function savePiece(piece: RecordingPiece): Promise<void> {
  await runOnStore("readwrite", (store: IDBObjectStore) => store.add(piece));
}

export function countPieces(camera: string): Promise<number> {
  return runOnStore("readonly", (store: IDBObjectStore) => store.index(INDEX_NAME).count(rangeOf(camera, 0)));
}

// Some pieces of a recording, oldest first, from the ones that started after `after`.
export function readPieces(camera: string, after: number, limit: number): Promise<RecordingPiece[]> {
  return runOnStore("readonly", (store: IDBObjectStore) => store.index(INDEX_NAME).getAll(rangeOf(camera, after, false), limit));
}

// Deletes the recordings of the buses that are not in the list, and what is too old of the others.
export async function deleteOldRecordings(openBusIdentifiers: string[]): Promise<void> {
  const oldestKept: number = Date.now() - LONGEST_RECORDING_MILLISECONDS;
  const isKept = ([camera, startedAt]: [string, number]): boolean => startedAt >= oldestKept && openBusIdentifiers.includes(camera.slice(0, camera.lastIndexOf("|")));
  await runOnStore("readwrite", (store: IDBObjectStore) => {
    // Only the keys are read, not the video.
    const request: IDBRequest<IDBCursor | null> = store.index(INDEX_NAME).openKeyCursor();
    request.onsuccess = () => {
      const cursor: IDBCursor | null = request.result;
      if (!cursor) return;
      if (!isKept(cursor.key as [string, number])) store.delete(cursor.primaryKey);
      cursor.continue();
    };
    return request;
  });
}
