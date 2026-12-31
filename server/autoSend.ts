// The switch of the automatic mode, for local development. Like server/nameVote.ts, it runs the real file of the Apps Script
// web app (apps-script/AutoSend.gs) with a stand-in for the properties of Google. A restart turns it off. Used by server/admin.ts.

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";

const storedProperties: Map<string, string> = new Map();
const properties = {
  getProperty: (key: string): string | null => storedProperties.get(key) ?? null,
  setProperty: (key: string, text: string): void => void storedProperties.set(key, text),
};
const context: Context = createContext({ PropertiesService: { getScriptProperties: () => properties }, console });
runInContext(readFileSync(new URL("../apps-script/AutoSend.gs", import.meta.url), "utf8"), context);

export function readAutoSend(): unknown {
  return context.readAutoSend();
}

export function saveAutoSend(isOn: unknown): unknown {
  return context.saveAutoSend(isOn);
}
