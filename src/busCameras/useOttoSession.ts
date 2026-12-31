// The session with OTTO that src/busCameras/useBusCameras.ts uses. There are two kinds:
//   - The operator's own account, typed in src/components/OttoAccountSection.tsx. It lasts until the tab closes, and the
//     password is never kept.
//   - Without one, a shared account (src/busCameras/ottoAccounts.ts), by itself, while "Buses OTTO" is on.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { startBackgroundTimer } from "../backgroundTimer";
import { signInToBusCameras } from "./busCameraApi";
import { keepSharedOttoSession, readSharedOttoSession, releaseSharedOttoSession, type SharedOttoSession } from "./ottoAccounts";

// Also how often a computer without a free account looks for one. The server lends each for three minutes.
const KEEP_MILLISECONDS: number = 60000;
const OWN_KEY_STORAGE_NAME: string = "cgm-bus-camera-session";
const OWN_USER_STORAGE_NAME: string = "cgm-bus-camera-user";

interface OwnSession {
  sessionKey: string;
  userName: string;
}

// How the automatic sign-in is going while there is no session.
export type AutomaticSignInState = "off" | "working" | "allInUse" | "failed";

export interface OttoSession {
  sessionKey: string | null;
  // The user of the open session; "" without one.
  userName: string;
  isOwnAccount: boolean;
  automaticState: AutomaticSignInState;
  signInWithOwnAccount: (userName: string, password: string) => Promise<void>;
  // Leaves the operator's own account; the shared ones take over if they are on.
  leaveOwnAccount: () => void;
  // OTTO no longer accepts this key.
  reportEnded: (sessionKey: string) => void;
}

function readOwnSession(): OwnSession | null {
  try {
    const sessionKey: string | null = sessionStorage.getItem(OWN_KEY_STORAGE_NAME);
    return sessionKey ? { sessionKey, userName: sessionStorage.getItem(OWN_USER_STORAGE_NAME) ?? "" } : null;
  } catch {
    return null;
  }
}

function storeOwnSession(session: OwnSession | null): void {
  try {
    if (session) {
      sessionStorage.setItem(OWN_KEY_STORAGE_NAME, session.sessionKey);
      sessionStorage.setItem(OWN_USER_STORAGE_NAME, session.userName);
    } else {
      sessionStorage.removeItem(OWN_KEY_STORAGE_NAME);
      sessionStorage.removeItem(OWN_USER_STORAGE_NAME);
    }
  } catch {
    // Storage blocked: the session does not survive a reload.
  }
}

// `isOn`: "Buses OTTO" is on and the server is within reach. `usesSharedAccounts`: the operator's choice in the settings.
export function useOttoSession(isOn: boolean, usesSharedAccounts: boolean): OttoSession {
  const [ownSession, setOwnSession] = useState<OwnSession | null>(readOwnSession);
  const [sharedSession, setSharedSession] = useState<SharedOttoSession | null>(null);
  const [automaticState, setAutomaticState] = useState<AutomaticSignInState>("off");
  const isAutomatic: boolean = isOn && usesSharedAccounts && !ownSession;
  // Set while the automatic sign-in runs: does the next round now, after OTTO closed a session.
  const renewReference = useRef<((endedSessionKey: string) => void) | null>(null);

  useEffect(() => {
    if (!isAutomatic) return;
    let isCancelled: boolean = false;
    let isBusy: boolean = false;
    let cancelTimer: () => void = () => undefined;
    // Kept until the server hears about it, so a failed round does not forget it.
    let endedSessionKey: string | null = null;
    const keep = async (): Promise<void> => {
      isBusy = true;
      const reportedKey: string | null = endedSessionKey;
      try {
        const session: SharedOttoSession | null = await keepSharedOttoSession(reportedKey);
        if (isCancelled) return;
        if (endedSessionKey === reportedKey) endedSessionKey = null;
        // The same object while the session is the same, so nothing is drawn again every minute.
        setSharedSession((previous: SharedOttoSession | null) => (previous?.sessionKey === session?.sessionKey ? previous : session));
        setAutomaticState(session ? "off" : "allInUse");
      } catch {
        // An open session goes on: only the next request to OTTO can tell that it ended.
        if (!isCancelled) setAutomaticState("failed");
      } finally {
        isBusy = false;
        if (!isCancelled) cancelTimer = startBackgroundTimer(() => void keep(), KEEP_MILLISECONDS);
      }
    };
    renewReference.current = (sessionKey: string): void => {
      endedSessionKey = sessionKey;
      setSharedSession(null);
      setAutomaticState("working");
      if (isBusy) return;
      cancelTimer();
      void keep();
    };
    // After a reload the known session is used at once, while the server confirms it.
    setSharedSession(readSharedOttoSession());
    setAutomaticState("working");
    void keep();
    return () => {
      isCancelled = true;
      cancelTimer();
      renewReference.current = null;
      setSharedSession(null);
      setAutomaticState("off");
      void releaseSharedOttoSession();
    };
  }, [isAutomatic]);

  const signInWithOwnAccount = useCallback(async (userName: string, password: string): Promise<void> => {
    const session: OwnSession = { sessionKey: await signInToBusCameras(userName, password), userName };
    storeOwnSession(session);
    setOwnSession(session);
  }, []);

  const leaveOwnAccount = useCallback((): void => {
    storeOwnSession(null);
    setOwnSession(null);
  }, []);

  const ownKey: string | null = ownSession?.sessionKey ?? null;
  const reportEnded = useCallback((sessionKey: string): void => {
    if (sessionKey === ownKey) leaveOwnAccount();
    else renewReference.current?.(sessionKey);
  }, [ownKey, leaveOwnAccount]);

  return useMemo(() => {
    const session: OwnSession | SharedOttoSession | null = ownSession ?? sharedSession;
    return {
      sessionKey: session?.sessionKey ?? null, userName: session?.userName ?? "", isOwnAccount: ownSession !== null,
      automaticState, signInWithOwnAccount, leaveOwnAccount, reportEnded,
    };
  }, [ownSession, sharedSession, automaticState, signInWithOwnAccount, leaveOwnAccount, reportEnded]);
}
