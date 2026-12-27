// The recordings that the computers pass to each other, for local development. It runs the real file of the Apps Script
// web app (apps-script/Recordings.gs) with small stand-ins for the services of Google it uses, so both always agree.
// server/index.ts calls `handleRecordingRequest` for the POST actions that start with "recording".

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";

const storedTexts: Map<string, string> = new Map();
const cache = {
  get: (key: string): string | null => storedTexts.get(key) ?? null,
  getAll: (keys: string[]): Record<string, string> => Object.fromEntries(keys.flatMap((key: string) => (storedTexts.has(key) ? [[key, storedTexts.get(key)!]] : []))),
  putAll: (entries: Record<string, string>): void => Object.entries(entries).forEach(([key, text]: [string, string]) => void storedTexts.set(key, text)),
};
const context: Context = createContext({
  CacheService: { getScriptCache: () => cache },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => undefined }) },
  CHUNK_SIZE: 90000,
});
["Cache.gs", "Recordings.gs"].forEach((fileName: string) => runInContext(readFileSync(new URL(`../apps-script/${fileName}`, import.meta.url), "utf8"), context));

const FUNCTION_BY_ACTION: Record<string, string> = {
  recordingSync: "syncRecordings",
  recordingClaim: "claimRecording",
  recordingAsk: "askForRecordings",
  recordingUpload: "uploadRecording",
  recordingDownload: "downloadRecording",
};

// Answers undefined for an action that is not of the recordings.
export function handleRecordingRequest(request: { action?: string }): unknown {
  const functionName: string | undefined = FUNCTION_BY_ACTION[request.action ?? ""];
  return functionName ? (context[functionName] as (body: unknown) => unknown)(request) : undefined;
}
