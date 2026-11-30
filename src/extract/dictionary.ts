import { hashSourceSync, validateMessage } from "@generic-translation/core";
import type { Diagnostic, ExtractedEntry } from "./types.js";

export interface DictionaryExtraction {
  entries: ExtractedEntry[];
  diagnostics: Diagnostic[];
  ids: Set<string>;
}

/** Find the 1-based line/column of a key in the JSON text (best effort, for diagnostics). */
function locate(text: string, key: string, fromIndex: number): { line: number; column: number; index: number } {
  const needle = JSON.stringify(key);
  let index = text.indexOf(needle, fromIndex);
  if (index < 0) index = text.indexOf(needle);
  if (index < 0) return { line: 1, column: 1, index: fromIndex };
  let line = 1;
  let lastBreak = -1;
  for (let i = 0; i < index; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lastBreak = i;
    }
  }
  return { line, column: index - lastBreak, index };
}

/**
 * Flatten a dictionary file. It is nested JSON whose leaves are either `"message"` or
 * `["message", { "context": "…" }]`; ids are dot paths.
 */
export function extractDictionary(text: string, file: string): DictionaryExtraction {
  const entries: ExtractedEntry[] = [];
  const diagnostics: Diagnostic[] = [];
  const ids = new Set<string>();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch (err) {
    diagnostics.push({ severity: "error", code: "invalid_dictionary", message: `Dictionary is not valid JSON: ${(err as Error).message}`, file, line: 1, column: 1 });
    return { entries, diagnostics, ids };
  }
  if (typeof data !== "object" || data === null || Array.isArray(data)) {
    diagnostics.push({ severity: "error", code: "invalid_dictionary", message: "Dictionary must be a JSON object.", file, line: 1, column: 1 });
    return { entries, diagnostics, ids };
  }

  let cursor = 0;
  const visit = (value: unknown, pathParts: string[]): void => {
    const key = pathParts[pathParts.length - 1]!;
    const loc = locate(text, key, cursor);
    cursor = loc.index + 1;
    const id = pathParts.join(".");
    const fail = (message: string, code: Diagnostic["code"] = "invalid_dictionary") =>
      diagnostics.push({ severity: "error", code, message, file, line: loc.line, column: loc.column });

    let source: string | undefined;
    let context: string | undefined;
    if (typeof value === "string") source = value;
    else if (Array.isArray(value)) {
      const [message, meta] = value as unknown[];
      if (typeof message !== "string" || value.length > 2) {
        return void fail(`Dictionary entry "${id}" must be "message" or ["message", { "context": "..." }].`);
      }
      source = message;
      if (meta !== undefined) {
        if (typeof meta !== "object" || meta === null || Array.isArray(meta)) {
          return void fail(`Dictionary entry "${id}": the second element must be an object like { "context": "..." }.`);
        }
        const ctx = (meta as { context?: unknown }).context;
        if (ctx !== undefined && typeof ctx !== "string") return void fail(`Dictionary entry "${id}": "context" must be a string.`);
        context = ctx || undefined;
      }
    } else if (typeof value === "object" && value !== null) {
      for (const [childKey, child] of Object.entries(value)) visit(child, [...pathParts, childKey]);
      return;
    } else {
      return void fail(`Dictionary entry "${id}" must be a string, got ${value === null ? "null" : typeof value}.`);
    }

    const check = validateMessage(source);
    if (!check.valid) return void fail(`Dictionary entry "${id}" is not a valid ICU message: ${check.error ?? "syntax error"}`, "invalid_icu");
    ids.add(id);
    const entry: ExtractedEntry = {
      kind: "dictionary",
      id,
      source,
      dataFormat: "ICU",
      hash: hashSourceSync({ source, context, dataFormat: "ICU" }),
      file,
      line: loc.line,
      column: loc.column,
    };
    if (context) entry.context = context;
    entries.push(entry);
  };

  for (const [key, value] of Object.entries(data)) visit(value, [key]);
  return { entries, diagnostics, ids };
}
