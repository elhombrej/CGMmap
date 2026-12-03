// A tiny key/value cache with a time-to-live per entry, kept in the server's memory and
// written to a JSON file on disk every few seconds. This is the "no database" store for
// everything users share: the tracked accidents/stopped vehicles with their reviews (24 hours)
// and short-lived copies of the upstream feeds.
//
// server/eventTracker.ts stores tracked events here, server/index.ts stores feed copies here,
// and the snapshot file lets a server restart (for example during a shift) keep the shared state.
// If this ever needs to run on several servers, this class is the one place to swap for Redis.

import { promises as fileSystem, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

// One stored value and the moment it stops being valid.
interface CacheEntry<StoredValue> {
  value: StoredValue;
  expiresAt: number;
}

export class SharedCache {
  private readonly entries: Map<string, CacheEntry<unknown>> = new Map();
  private isDirty: boolean = false;

  // `snapshotFilePath` is where the persistent part of the cache is written.
  // Only keys that start with one of `persistentKeyPrefixes` are written, so large feed copies stay in memory only.
  constructor(
    private readonly snapshotFilePath: string,
    private readonly persistentKeyPrefixes: string[],
  ) {
    this.loadSnapshot();
  }

  // Returns the value if it exists and has not expired yet.
  get<StoredValue>(key: string): StoredValue | undefined {
    const entry: CacheEntry<unknown> | undefined = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.entries.delete(key);
      this.markDirtyIfPersistent(key);
      return undefined;
    }
    return entry.value as StoredValue;
  }

  // Stores a value that expires `timeToLiveMilliseconds` from now.
  set<StoredValue>(key: string, value: StoredValue, timeToLiveMilliseconds: number): void {
    this.entries.set(key, { value, expiresAt: Date.now() + timeToLiveMilliseconds });
    this.markDirtyIfPersistent(key);
  }

  delete(key: string): void {
    this.entries.delete(key);
    this.markDirtyIfPersistent(key);
  }

  // Lists every live value whose key starts with `prefix`, used to read all tracked events at once.
  valuesWithPrefix<StoredValue>(prefix: string): StoredValue[] {
    const values: StoredValue[] = [];
    for (const key of [...this.entries.keys()]) {
      if (!key.startsWith(prefix)) continue;
      const value: StoredValue | undefined = this.get<StoredValue>(key);
      if (value !== undefined) values.push(value);
    }
    return values;
  }

  // Drops expired entries. Called on a timer by server/index.ts.
  pruneExpired(): void {
    const now: number = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.expiresAt <= now) {
        this.entries.delete(key);
        this.markDirtyIfPersistent(key);
      }
    }
  }

  // Writes the persistent entries to disk if anything changed since the last write.
  async saveSnapshot(): Promise<void> {
    if (!this.isDirty) return;
    this.isDirty = false;
    await fileSystem.mkdir(dirname(this.snapshotFilePath), { recursive: true });
    const temporaryPath: string = this.snapshotFilePath + ".tmp";
    // Writing to a temporary file and renaming it keeps the snapshot intact if the process dies mid-write.
    await fileSystem.writeFile(temporaryPath, JSON.stringify(this.collectPersistentEntries()));
    await fileSystem.rename(temporaryPath, this.snapshotFilePath);
  }

  // Synchronous variant used while the process is shutting down, when async work may not finish.
  saveSnapshotNow(): void {
    mkdirSync(dirname(this.snapshotFilePath), { recursive: true });
    writeFileSync(this.snapshotFilePath, JSON.stringify(this.collectPersistentEntries()));
  }

  private collectPersistentEntries(): Array<[string, CacheEntry<unknown>]> {
    return [...this.entries].filter(([key]) => this.isPersistentKey(key));
  }

  private loadSnapshot(): void {
    try {
      const savedEntries: Array<[string, CacheEntry<unknown>]> = JSON.parse(readFileSync(this.snapshotFilePath, "utf8"));
      const now: number = Date.now();
      savedEntries.forEach(([key, entry]) => {
        if (entry.expiresAt > now) this.entries.set(key, entry);
      });
    } catch {
      // No snapshot yet (first run) or an unreadable file: start empty.
    }
  }

  private isPersistentKey(key: string): boolean {
    return this.persistentKeyPrefixes.some((prefix: string) => key.startsWith(prefix));
  }

  private markDirtyIfPersistent(key: string): void {
    if (this.isPersistentKey(key)) this.isDirty = true;
  }
}
