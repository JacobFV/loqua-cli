/** Programmatic API: the same building blocks the `generic-translation` binary uses. */
export { run, buildProgram } from "./program.js";
export { VERSION } from "./version.js";
export { EXIT, CliError, ApiError } from "./errors.js";
export { loadConfig, normalizeConfig, findConfig, writeConfig, parseLocaleList, CONFIG_FILE, DEFAULT_OUTPUT, DEFAULT_SRC, FILE_FORMATS } from "./config.js";
export type { GenericTranslationConfig, RawConfig, LoadedConfig, FileFormat, FileGroupConfig } from "./config.js";
export { extractProject, extractFromSource, extractDictionary, dedupe, formatDiagnostic } from "./extract/index.js";
export type { ExtractedEntry, UniqueEntry, Diagnostic, DiagnosticCode, ProjectExtraction, SourceLocation } from "./extract/index.js";
export { localePath, compileLocalePattern, mapLocaleFiles } from "./paths.js";
export { readLock, writeLock, pendingEntries, updateLockEntries, emptyLock, lockPath, LOCK_FILE } from "./lock.js";
export type { Lock, LockEntry, LockFileRecord } from "./lock.js";
export { detectFramework, describeFramework } from "./framework.js";
export type { Framework, FrameworkInfo } from "./framework.js";
