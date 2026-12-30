// The shared history of the travel times, for local development. Like server/dayReport.ts, it runs the real file of the
// Apps Script web app (apps-script/TravelTimesHistory.gs) with small stand-ins for the services of Google. Everything
// stays in memory: a restart goes back to the history published with the map. Used by server/index.ts.

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";

const storedTexts: Map<string, string> = new Map();
const storedProperties: Map<string, string> = new Map();

const cache = {
  get: (key: string): string | null => storedTexts.get(key) ?? null,
  getAll: (keys: string[]): Record<string, string> => Object.fromEntries(keys.flatMap((key: string) => (storedTexts.has(key) ? [[key, storedTexts.get(key)!]] : []))),
  putAll: (entries: Record<string, string>): void => Object.entries(entries).forEach(([key, text]: [string, string]) => void storedTexts.set(key, text)),
};
const properties = {
  getKeys: (): string[] => [...storedProperties.keys()],
  getProperties: (): Record<string, string> => Object.fromEntries(storedProperties),
  setProperty: (key: string, text: string): void => void storedProperties.set(key, text),
  setProperties: (entries: Record<string, string>): void => Object.entries(entries).forEach(([key, text]: [string, string]) => void storedProperties.set(key, text)),
  deleteProperty: (key: string): void => void storedProperties.delete(key),
};
const context: Context = createContext({
  CacheService: { getScriptCache: () => cache },
  LockService: { getScriptLock: () => ({ waitLock: () => undefined, releaseLock: () => undefined }) },
  PropertiesService: { getScriptProperties: () => properties },
  CHUNK_SIZE: 90000,
  console,
});
["Cache.gs", "TravelTimes.gs", "TravelTimesHistory.gs"].forEach((fileName: string) => runInContext(readFileSync(new URL(`../apps-script/${fileName}`, import.meta.url), "utf8"), context));

// ?src=tthistory
export function readTravelTimesHistory(): string {
  return context.handleTravelTimesHistory();
}

// Answers undefined for an action that is not of the history.
export function handleTravelTimesHistoryRequest(request: { action?: string }): unknown {
  return request.action === "travelTimeHistory" ? context.saveTravelTimesHistory(request) : undefined;
}
