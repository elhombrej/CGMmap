// The shared OTTO accounts, so the bus cameras work without anybody typing a password. The map's server
// (apps-script/OttoAccounts.gs, server/ottoAccounts.ts locally) lends each computer one that no other computer with the map
// is using, and this file signs in to OTTO with it. src/busCameras/useOttoSession.ts decides when.
//
// The accounts are not in this code, which is public. A password is used for one request and is not stored or logged.
// The session is kept in localStorage: the tabs of a browser use the same one, instead of taking an account each.

import { postApiJson } from "../api";
import { recordDiagnostic } from "../diagnosticLog";
import { BusCameraRefusedError, signInToBusCameras } from "./busCameraApi";

export interface SharedOttoSession {
  sessionKey: string;
  userName: string;
  signedInAt: number;
}

const SESSION_STORAGE_NAME: string = "cgm-otto-shared-session";
const HOLDER_STORAGE_NAME: string = "cgm-otto-holder";
const SIGN_IN_LOCK_NAME: string = "cgm-otto-sign-in";
// A session that OTTO closes sooner than this did not expire: somebody else is probably using the account.
const SHORT_SESSION_MILLISECONDS: number = 10 * 60000;
// More accounts than this are not tried in a row.
const MAXIMUM_SIGN_INS_IN_A_ROW: number = 5;

interface AccountAnswer {
  userName?: string | null;
  password?: string;
  error?: string;
}

// Used when the browser blocks storage; then each tab is on its own.
const valuesInMemory: Map<string, string> = new Map();

function readValue(name: string): string | null {
  try {
    return localStorage.getItem(name);
  } catch {
    return valuesInMemory.get(name) ?? null;
  }
}

function writeValue(name: string, value: string | null): void {
  try {
    if (value === null) localStorage.removeItem(name);
    else localStorage.setItem(name, value);
  } catch {
    if (value === null) valuesInMemory.delete(name);
    else valuesInMemory.set(name, value);
  }
}

// Tells this browser apart from the others.
function readHolder(): string {
  const known: string | null = readValue(HOLDER_STORAGE_NAME);
  if (known) return known;
  const holder: string = crypto.randomUUID();
  writeValue(HOLDER_STORAGE_NAME, holder);
  return holder;
}

export function readSharedOttoSession(): SharedOttoSession | null {
  try {
    const stored: Partial<SharedOttoSession> | null = JSON.parse(readValue(SESSION_STORAGE_NAME) ?? "null");
    if (stored?.sessionKey && stored.userName) return { sessionKey: stored.sessionKey, userName: stored.userName, signedInAt: Number(stored.signedInAt) || 0 };
  } catch {
    // Unreadable text counts as no session.
  }
  return null;
}

function askForAccount(details: { keeps?: string; ended?: string; refused?: string; release?: boolean }): Promise<AccountAnswer> {
  return postApiJson<AccountAnswer>({ action: "ottoAccount", holder: readHolder(), ...details });
}

// One tab at a time, so two of them do not sign in at once.
function inTurn<Result>(work: () => Promise<Result>): Promise<Result> {
  return navigator.locks ? (navigator.locks.request(SIGN_IN_LOCK_NAME, work) as Promise<Result>) : work();
}

// Makes sure this browser has an account and an open session with it, and tells the server that it is still in use. Called
// again every minute. `endedSessionKey` is a session that OTTO closed. Resolves to null when every account is in use, and
// rejects when the server has no accounts or something cannot be reached.
export function keepSharedOttoSession(endedSessionKey: string | null): Promise<SharedOttoSession | null> {
  return inTurn(async () => {
    const stored: SharedOttoSession | null = readSharedOttoSession();
    // Another tab may have replaced the closed session already.
    const isEnded: boolean = stored !== null && stored.sessionKey === endedSessionKey;
    if (isEnded) writeValue(SESSION_STORAGE_NAME, null);
    const wasShort: boolean = isEnded && Date.now() - stored!.signedInAt < SHORT_SESSION_MILLISECONDS;
    let answer: AccountAnswer = await askForAccount(!stored ? {} : !isEnded ? { keeps: stored.userName } : wasShort ? { refused: stored.userName } : { ended: stored.userName });

    for (let attempt: number = 1; ; attempt++) {
      if (answer.error) throw new Error(answer.error);
      if (stored && !isEnded && answer.userName === stored.userName) return stored;
      // Whatever was stored belongs to an account that is now somebody else's.
      writeValue(SESSION_STORAGE_NAME, null);
      if (!answer.userName || !answer.password) return null;
      try {
        const session: SharedOttoSession = { sessionKey: await signInToBusCameras(answer.userName, answer.password), userName: answer.userName, signedInAt: Date.now() };
        writeValue(SESSION_STORAGE_NAME, JSON.stringify(session));
        recordDiagnostic(`otto: sesión abierta con una cuenta compartida (intento ${attempt})`);
        return session;
      } catch (error) {
        if (!(error instanceof BusCameraRefusedError)) throw error;
        recordDiagnostic(`otto: una cuenta compartida no fue aceptada (código ${error.code})`);
        if (attempt >= MAXIMUM_SIGN_INS_IN_A_ROW) return null;
        answer = await askForAccount({ refused: answer.userName });
      }
    }
  });
}

// Gives the account back, for another computer. When this fails, it is free anyway after three minutes.
export async function releaseSharedOttoSession(): Promise<void> {
  await inTurn(async () => {
    writeValue(SESSION_STORAGE_NAME, null);
    await askForAccount({ release: true });
  }).catch(() => undefined);
}
