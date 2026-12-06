// A small copy of data in this browser's localStorage, so the map can paint something the moment the page opens
// while the real request is still on its way ("stale while revalidate"). Used for the camera list
// (src/App.tsx, 7 days: it changes rarely) and for the last Waze snapshot and shared events
// (src/hooks/useSharedState.ts, 10 minutes: old incidents must never look current).
//
// A copy older than `maximumAgeMilliseconds` is ignored. Every failure (storage full or blocked, damaged JSON)
// just means "no copy": the caller then waits for the network exactly as before.

const KEY_PREFIX: string = "cgm-cache-v1:";

interface StoredCopy<Value> {
  savedAt: number;
  value: Value;
}

// The saved value and when it was saved, or null when there is none or it is too old.
export function readCached<Value>(name: string, maximumAgeMilliseconds: number): { value: Value; savedAt: number } | null {
  try {
    const text: string | null = localStorage.getItem(KEY_PREFIX + name);
    if (!text) return null;
    const stored: StoredCopy<Value> = JSON.parse(text);
    if (typeof stored.savedAt !== "number" || Date.now() - stored.savedAt > maximumAgeMilliseconds) return null;
    return { value: stored.value, savedAt: stored.savedAt };
  } catch {
    return null;
  }
}

export function writeCached<Value>(name: string, value: Value): void {
  try {
    localStorage.setItem(KEY_PREFIX + name, JSON.stringify({ savedAt: Date.now(), value } satisfies StoredCopy<Value>));
  } catch {
    // Storage full or blocked: the next page open waits for the network, as it always did.
  }
}
