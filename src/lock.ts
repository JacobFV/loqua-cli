import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { UniqueEntry } from "./extract/types.js";

export const LOCK_FILE = "generic-translation.lock.json";
export const LOCK_VERSION = 1;

export interface LockEntry {
  source: string;
  context?: string;
  id?: string;
  /** Target locales known to be translated for this hash. */
  locales: string[];
}

export interface LockFileRecord {
  format: string;
  /** sha256 of the source file content. */
  contentHash: string;
  fileId: string;
  locales: string[];
}

export interface Lock {
  version: number;
  projectId?: string;
  entries: Record<string, LockEntry>;
  files: Record<string, LockFileRecord>;
}

export function emptyLock(projectId?: string): Lock {
  return { version: LOCK_VERSION, ...(projectId ? { projectId } : {}), entries: {}, files: {} };
}

export function lockPath(configPath: string): string {
  return path.join(path.dirname(configPath), LOCK_FILE);
}

/** Read the lock; anything unreadable, from another version or another project counts as empty. */
export function readLock(file: string, projectId?: string): Lock {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<Lock>;
    if (parsed.version !== LOCK_VERSION || typeof parsed.entries !== "object" || parsed.entries === null) return emptyLock(projectId);
    if (projectId && parsed.projectId && projectId !== "current" && parsed.projectId !== "current" && parsed.projectId !== projectId) {
      return emptyLock(projectId);
    }
    return { version: LOCK_VERSION, projectId: parsed.projectId ?? projectId, entries: parsed.entries, files: parsed.files ?? {} };
  } catch {
    return emptyLock(projectId);
  }
}

function sortKeys<T>(record: Record<string, T>): Record<string, T> {
  return Object.fromEntries(Object.entries(record).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

export function writeLock(file: string, lock: Lock): void {
  const entries = sortKeys(lock.entries);
  for (const entry of Object.values(entries)) entry.locales = [...new Set(entry.locales)].sort();
  const files = sortKeys(lock.files);
  for (const record of Object.values(files)) record.locales = [...new Set(record.locales)].sort();
  const out: Lock = { version: LOCK_VERSION, ...(lock.projectId && lock.projectId !== "current" ? { projectId: lock.projectId } : {}), entries, files };
  fs.writeFileSync(file, JSON.stringify(out, null, 2) + "\n");
}

/** Entries that still need work for at least one of `locales`, according to the lock. */
export function pendingEntries(lock: Lock, entries: UniqueEntry[], locales: string[]): UniqueEntry[] {
  return entries.filter((entry) => {
    const known = lock.entries[entry.hash];
    if (!known) return true;
    return locales.some((locale) => !known.locales.includes(locale));
  });
}

/**
 * Rebuild the lock's entries from the current extraction: stale hashes are dropped and each
 * hash lists the locales for which `translated(hash, locale)` is true (plus previously known
 * ones for locales that were not part of this run).
 */
export function updateLockEntries(lock: Lock, entries: UniqueEntry[], locales: string[], translated: (hash: string, locale: string) => boolean): void {
  const next: Record<string, LockEntry> = {};
  for (const entry of entries) {
    const previous = lock.entries[entry.hash]?.locales ?? [];
    const kept = previous.filter((locale) => !locales.includes(locale));
    const done = locales.filter((locale) => translated(entry.hash, locale));
    const record: LockEntry = { source: entry.source, locales: [...kept, ...done] };
    if (entry.context) record.context = entry.context;
    if (entry.id) record.id = entry.id;
    next[entry.hash] = record;
  }
  lock.entries = next;
}

export function contentHash(content: string): string {
  return createHash("sha256").update(content, "utf8").digest("hex").slice(0, 32);
}
