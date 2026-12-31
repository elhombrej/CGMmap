// The vote for the application's name, for local development. Like server/dayReport.ts, it runs the real file of the Apps
// Script web app (apps-script/NameVote.gs) with small stand-ins for the services of Google, so both always agree.
// Everything stays in memory: a restart forgets the votes. Used by server/index.ts.

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";

const storedProperties: Map<string, string> = new Map();
const properties = {
  getProperties: (): Record<string, string> => Object.fromEntries(storedProperties),
  setProperty: (key: string, text: string): void => void storedProperties.set(key, text),
  deleteProperty: (key: string): void => void storedProperties.delete(key),
};
const context: Context = createContext({
  LockService: { getScriptLock: () => ({ tryLock: () => true, waitLock: () => undefined, releaseLock: () => undefined }) },
  PropertiesService: { getScriptProperties: () => properties },
  // No cached copy: every reading comes from the properties above.
  readCache: () => null,
  writeCache: () => undefined,
  console,
});
runInContext(readFileSync(new URL("../apps-script/NameVote.gs", import.meta.url), "utf8"), context);

const FUNCTION_BY_ACTION: Record<string, string> = { nameVote: "saveNameVote", nameVoteOption: "addNameVoteOption" };

// ?src=namevote
export function readNameVote(): unknown {
  return context.handleNameVote();
}

// For the admin site (server/admin.ts).
export function removeNameVoteOption(optionIdentifier: unknown): unknown {
  return context.removeNameVoteOption(optionIdentifier);
}

// Answers undefined for an action that is not of the vote.
export function handleNameVoteRequest(request: { action?: string }): unknown {
  const functionName: string | undefined = FUNCTION_BY_ACTION[request.action ?? ""];
  return functionName ? context[functionName](request) : undefined;
}
