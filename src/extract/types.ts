export interface SourceLocation {
  /** Path relative to the project root (posix separators). */
  file: string;
  /** 1-based. */
  line: number;
  /** 1-based. */
  column: number;
}

export type EntryKind = "jsx" | "t" | "msg" | "dictionary";

/** One translatable unit found in source. */
export interface ExtractedEntry extends SourceLocation {
  kind: EntryKind;
  source: string;
  context?: string;
  id?: string;
  dataFormat: "ICU";
  hash: string;
}

export type DiagnosticCode =
  | "parse_error"
  | "non_literal_child"
  | "unsupported_template"
  | "dynamic_t_argument"
  | "dynamic_context"
  | "dynamic_prop"
  | "invalid_icu"
  | "invalid_dictionary"
  | "missing_prop"
  | "missing_value"
  | "unknown_dictionary_id"
  | "nested_t"
  | "empty_message"
  | "duplicate_id"
  | "incompatible_translation"
  | "invalid_translation"
  | "unknown_hash"
  | "invalid_locale_file";

export interface Diagnostic extends SourceLocation {
  severity: "error" | "warning";
  code: DiagnosticCode;
  message: string;
}

/** A unique message (by hash) with every place it appears. */
export interface UniqueEntry {
  hash: string;
  source: string;
  context?: string;
  id?: string;
  dataFormat: "ICU";
  locations: SourceLocation[];
}

export function formatDiagnostic(d: Diagnostic): string {
  return `${d.file}:${d.line}:${d.column} ${d.severity} ${d.code}: ${d.message}`;
}
