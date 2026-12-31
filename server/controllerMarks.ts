// The operators' marks on the Omnia controllers, for local development. Like server/dayReport.ts, it runs the real file of
// the Apps Script web app (apps-script/ControllerMarks.gs) with small stand-ins for the services of Google, so both always
// agree. The stored entries live in the shared cache, which index.ts writes to disk, so a restart keeps the marks.

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";
import type { ControllerMarkHistory, ControllerMarks } from "../shared/types.js";
import type { SharedCache } from "./sharedCache.js";

// The cache entry that stands in for Script Properties; index.ts lists it among the ones written to disk.
export const CONTROLLER_MARKS_KEY: string = "controllerMarkProperties";
// The cache needs a lifetime for every entry; the marks have none, so they get a hundred years.
const LIFETIME_MILLISECONDS: number = 100 * 365 * 24 * 3600000;

const FUNCTION_BY_ACTION: Record<string, string> = { controllerMark: "saveControllerMark", controllerMarkReset: "resetControllerMarks" };

export interface ControllerMarkStore {
  // Both lists, for ?src=state.
  read: () => { marks: ControllerMarks; history: ControllerMarkHistory };
  // Answers undefined for an action that is not of the marks.
  handleRequest: (request: { action?: string }) => unknown;
}

// Called once by server/index.ts with the cache that is saved to disk.
export function createControllerMarkStore(sharedCache: SharedCache): ControllerMarkStore {
  const readProperties = (): Record<string, string> => ({ ...sharedCache.get<Record<string, string>>(CONTROLLER_MARKS_KEY) });
  const properties = {
    getProperties: readProperties,
    setProperty: (key: string, text: string): void => sharedCache.set(CONTROLLER_MARKS_KEY, { ...readProperties(), [key]: text }, LIFETIME_MILLISECONDS),
    deleteProperty: (key: string): void => {
      const { [key]: _deleted, ...others } = readProperties();
      sharedCache.set(CONTROLLER_MARKS_KEY, others, LIFETIME_MILLISECONDS);
    },
  };
  const context: Context = createContext({
    LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => undefined, releaseLock: () => undefined }) },
    PropertiesService: { getScriptProperties: () => properties },
    // No cached copy: every reading comes from the properties above.
    readCache: () => null,
    writeCache: () => undefined,
    localToday: () => new Date(Date.now() - 3 * 3600000).toISOString().slice(0, 10),
    TT_OFFSET_MINUTES: -180,
    console,
  });
  runInContext(readFileSync(new URL("../apps-script/ControllerMarks.gs", import.meta.url), "utf8"), context);
  return {
    read: () => context.readControllerMarks(),
    handleRequest: (request: { action?: string }): unknown => {
      const functionName: string | undefined = FUNCTION_BY_ACTION[request.action ?? ""];
      return functionName ? context[functionName](request) : undefined;
    },
  };
}
