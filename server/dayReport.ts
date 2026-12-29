// The day behind the "Reporte de tránsito" document, for local development. Like server/recordings.ts, it runs the real
// file of the Apps Script web app (apps-script/DayReport.gs) with small stand-ins for the services of Google, so both
// always agree. Everything stays in memory: a restart forgets the day. Used by server/index.ts.

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";
import type { TrackedEvent } from "../shared/types.js";

const storedTexts: Map<string, string> = new Map();
const storedProperties: Map<string, string> = new Map();
let sharedEvents: TrackedEvent[] = [];

const cache = {
  get: (key: string): string | null => storedTexts.get(key) ?? null,
  getAll: (keys: string[]): Record<string, string> => Object.fromEntries(keys.flatMap((key: string) => (storedTexts.has(key) ? [[key, storedTexts.get(key)!]] : []))),
  put: (key: string, text: string): void => void storedTexts.set(key, text),
  putAll: (entries: Record<string, string>): void => Object.entries(entries).forEach(([key, text]: [string, string]) => void storedTexts.set(key, text)),
  remove: (key: string): void => void storedTexts.delete(key),
};
const properties = {
  getProperties: (): Record<string, string> => Object.fromEntries(storedProperties),
  setProperties: (entries: Record<string, string>): void => Object.entries(entries).forEach(([key, text]: [string, string]) => void storedProperties.set(key, text)),
  deleteProperty: (key: string): void => void storedProperties.delete(key),
};
const context: Context = createContext({
  CacheService: { getScriptCache: () => cache },
  LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => undefined }) },
  PropertiesService: { getScriptProperties: () => properties },
  readSharedEvents: () => sharedEvents,
  localToday: () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10),
  TT_OFFSET_MINUTES: -180,
  CHUNK_SIZE: 90000,
  console,
});
["Cache.gs", "DayReport.gs"].forEach((fileName: string) => runInContext(readFileSync(new URL(`../apps-script/${fileName}`, import.meta.url), "utf8"), context));

const FUNCTION_BY_ACTION: Record<string, string> = { dayReportControllers: "saveDayReportControllers", dayReportEdit: "saveDayReportEdit" };

// ?src=dayreport, with the events the local server tracks.
export function readDayReport(events: TrackedEvent[]): unknown {
  sharedEvents = events;
  return context.handleDayReport();
}

// Answers undefined for an action that is not of the document.
export function handleDayReportRequest(request: { action?: string }): unknown {
  const functionName: string | undefined = FUNCTION_BY_ACTION[request.action ?? ""];
  return functionName ? context[functionName](request) : undefined;
}
