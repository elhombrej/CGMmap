// The actions of the admin site, for local development. It runs the real file of the Apps Script web app
// (apps-script/Admin.gs), so the list of actions and the refusal of operators are the same ones. Used by server/index.ts.

import { readFileSync } from "node:fs";
import { createContext, runInContext, type Context } from "node:vm";

import { readAutoSend, saveAutoSend } from "./autoSend.js";
import { removeNameVoteOption } from "./nameVote.js";

// `isAdminToken` is the check of server/index.ts, which owns the sign-in. The answer is undefined for an action that is not
// of the admin site.
export function createAdminHandler(isAdminToken: (token: unknown) => boolean): (request: { action?: string }) => unknown {
  const context: Context = createContext({ isAdminToken, removeNameVoteOption, readAutoSend, saveAutoSend });
  runInContext(readFileSync(new URL("../apps-script/Admin.gs", import.meta.url), "utf8"), context);
  return (request: { action?: string }): unknown => (context.isAdminAction(request.action) ? context.handleAdminAction(request) : undefined);
}
