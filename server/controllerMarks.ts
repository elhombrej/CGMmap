// Local counterpart of apps-script/ControllerMarks.gs: the "Encendido" / "Apagado" marks of the Omnia controllers.
// server/index.ts calls `list` for ?src=state and `save` for POST {"action":"controllerMark"}. The marks live in the
// SharedCache, whose snapshot on disk keeps them across restarts.

import type { ControllerMark, ControllerMarkChange, EventViewer } from "../shared/types.js";
import type { SharedCache } from "./sharedCache.js";

export const CONTROLLER_MARK_KEY_PREFIX: string = "controllerMark:";
// SharedCache needs a lifetime; marks never expire, so this is simply very long (ten years).
const MARK_LIFETIME_MILLISECONDS: number = 10 * 365 * 24 * 3600 * 1000;
const MAXIMUM_VIEWERS_PER_CONTROLLER: number = 5;

// What is stored: the mark plus its controller, because the cache lists values without their keys.
interface StoredControllerMark {
  identifier: string;
  mark: ControllerMark;
}

export class ControllerMarkStore {
  constructor(private readonly cache: SharedCache) {}

  // Every mark by Omnia controller id.
  list(): Record<string, ControllerMark> {
    return Object.fromEntries(
      this.cache.valuesWithPrefix<StoredControllerMark>(CONTROLLER_MARK_KEY_PREFIX).map((stored: StoredControllerMark) => [stored.identifier, stored.mark]),
    );
  }

  // Applies one change, with the same rules as saveControllerMark in ControllerMarks.gs.
  save(identifier: string, change: ControllerMarkChange, userName: string): void {
    const key: string = CONTROLLER_MARK_KEY_PREFIX + identifier;
    if (change === "clear") return this.cache.delete(key);
    const previous: ControllerMark = this.cache.get<StoredControllerMark>(key)?.mark ?? { status: null, userName: "", markedAt: 0, viewers: [] };
    let mark: ControllerMark = previous;
    if (change !== "view") {
      mark = { ...previous, status: change, userName, markedAt: Date.now() };
    } else if (!previous.viewers.some((viewer: EventViewer) => viewer.userName === userName)) {
      mark = { ...previous, viewers: [...previous.viewers, { userName, viewedAt: Date.now() }].slice(-MAXIMUM_VIEWERS_PER_CONTROLLER) };
    }
    this.cache.set<StoredControllerMark>(key, { identifier, mark }, MARK_LIFETIME_MILLISECONDS);
  }
}
