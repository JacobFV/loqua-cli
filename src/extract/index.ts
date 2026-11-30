import fs from "node:fs";
import path from "node:path";
import { glob } from "tinyglobby";
import type { GenericTranslationConfig } from "../config.js";
import { extractDictionary } from "./dictionary.js";
import { extractFromSource, mentionsGenericTranslation } from "./source.js";
import { extractFromVue, vueMentionsGenericTranslation } from "./vue.js";
import type { Diagnostic, ExtractedEntry, UniqueEntry } from "./types.js";

export * from "./types.js";
export { extractFromSource } from "./source.js";
export { extractFromVue } from "./vue.js";
export { extractDictionary } from "./dictionary.js";

export const DEFAULT_IGNORE = ["**/node_modules/**", "**/dist/**", "**/build/**", "**/.next/**", "**/.git/**", "**/*.d.ts"];

export interface ProjectExtraction {
  /** Every occurrence, in file/line order. */
  entries: ExtractedEntry[];
  /** Deduplicated by hash, sorted by hash. */
  unique: UniqueEntry[];
  diagnostics: Diagnostic[];
  filesScanned: number;
  filesWithMessages: number;
}

export function toPosix(p: string): string {
  return p.split(path.sep).join("/");
}

export function dedupe(entries: ExtractedEntry[]): { unique: UniqueEntry[]; diagnostics: Diagnostic[] } {
  const byHash = new Map<string, UniqueEntry>();
  const byId = new Map<string, ExtractedEntry>();
  const diagnostics: Diagnostic[] = [];
  for (const entry of entries) {
    const location = { file: entry.file, line: entry.line, column: entry.column };
    const existing = byHash.get(entry.hash);
    if (existing) {
      existing.locations.push(location);
      if (!existing.id && entry.id) existing.id = entry.id;
    } else {
      const unique: UniqueEntry = { hash: entry.hash, source: entry.source, dataFormat: entry.dataFormat, locations: [location] };
      if (entry.context) unique.context = entry.context;
      if (entry.id) unique.id = entry.id;
      byHash.set(entry.hash, unique);
    }
    if (entry.id) {
      const first = byId.get(entry.id);
      if (!first) byId.set(entry.id, entry);
      else if (first.hash !== entry.hash) {
        diagnostics.push({
          ...location,
          severity: "warning",
          code: "duplicate_id",
          message: `id "${entry.id}" is also used for a different message at ${first.file}:${first.line}:${first.column}.`,
        });
      }
    }
  }
  const unique = [...byHash.values()].sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
  return { unique, diagnostics };
}

/** Scan the project described by `config` (paths relative to `root`). */
export async function extractProject(root: string, config: Pick<GenericTranslationConfig, "src" | "dictionary">): Promise<ProjectExtraction> {
  const entries: ExtractedEntry[] = [];
  const diagnostics: Diagnostic[] = [];

  let dictionaryIds: Set<string> | undefined;
  if (config.dictionary) {
    const abs = path.resolve(root, config.dictionary);
    const rel = toPosix(path.relative(root, abs));
    let text: string | undefined;
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      diagnostics.push({ severity: "error", code: "invalid_dictionary", message: `Dictionary file not found: ${rel}`, file: rel, line: 1, column: 1 });
    }
    if (text !== undefined) {
      const result = extractDictionary(text, rel);
      entries.push(...result.entries);
      diagnostics.push(...result.diagnostics);
      dictionaryIds = result.ids;
    }
  }

  const files = (await glob(config.src, { cwd: root, ignore: DEFAULT_IGNORE, onlyFiles: true, dot: false })).sort();
  let filesWithMessages = 0;
  for (const rel of files) {
    const code = await fs.promises.readFile(path.join(root, rel), "utf8");
    const isVue = rel.toLowerCase().endsWith(".vue");
    if (!(isVue ? vueMentionsGenericTranslation(code) : mentionsGenericTranslation(code))) continue;
    const result = isVue ? extractFromVue(code, toPosix(rel), { dictionaryIds }) : extractFromSource(code, toPosix(rel), { dictionaryIds });
    if (result.entries.length > 0) filesWithMessages++;
    entries.push(...result.entries);
    diagnostics.push(...result.diagnostics);
  }

  const { unique, diagnostics: dupes } = dedupe(entries);
  diagnostics.push(...dupes);
  return { entries, unique, diagnostics, filesScanned: files.length, filesWithMessages };
}
