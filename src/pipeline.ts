import fs from "node:fs";
import path from "node:path";
import type { Job, GenericTranslation } from "@generic-translation/core";
import type { FileFormat } from "./config.js";
import type { Context } from "./context.js";
import { CliError, EXIT } from "./errors.js";
import { extractProject, formatDiagnostic, type Diagnostic, type ProjectExtraction, type UniqueEntry } from "./extract/index.js";
import { contentHash, pendingEntries, updateLockEntries, type Lock } from "./lock.js";
import { localePath, mapLocaleFiles } from "./paths.js";
import { c, plural, progress, spinner, ui } from "./ui.js";

/** The API accepts at most this many entries per call. */
export const ENTRY_CHUNK = 2000;

export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export function sortedMap(map: Record<string, string>): Record<string, string> {
  return Object.fromEntries(Object.entries(map).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
}

/** Write a file only when its content changed. Returns true when written. */
export function writeIfChanged(file: string, content: string): boolean {
  try {
    if (fs.readFileSync(file, "utf8") === content) return false;
  } catch {
    /* new file */
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
  return true;
}

export function writeJsonMap(file: string, map: Record<string, string>): boolean {
  return writeIfChanged(file, JSON.stringify(sortedMap(map), null, 2) + "\n");
}

export function printDiagnostics(diagnostics: Diagnostic[]): { errors: number; warnings: number } {
  let errors = 0;
  let warnings = 0;
  for (const d of diagnostics) {
    if (d.severity === "error") errors++;
    else warnings++;
    const where = c.bold(`${d.file}:${d.line}:${d.column}`);
    const label = d.severity === "error" ? c.red("error") : c.yellow("warning");
    ui.log(`${where} ${label} ${c.dim(d.code)} ${d.message}`);
  }
  return { errors, warnings };
}

/** Run extraction with a spinner, print diagnostics, and fail on errors unless told otherwise. */
export async function runExtraction(ctx: Context, opts: { ignoreErrors?: boolean; quietDiagnostics?: boolean } = {}): Promise<ProjectExtraction> {
  const spin = spinner("Scanning source files");
  let result: ProjectExtraction;
  try {
    result = await extractProject(ctx.root, ctx.config);
  } catch (err) {
    spin.fail("Extraction failed");
    throw err;
  }
  spin.succeed(
    `Found ${plural(result.unique.length, "message")} in ${plural(result.filesWithMessages, "file")} ${c.dim(`(${result.filesScanned} scanned)`)}`,
  );
  if (!opts.quietDiagnostics) {
    const { errors } = printDiagnostics(result.diagnostics);
    if (errors > 0 && !opts.ignoreErrors) {
      throw new ExtractionError(result);
    }
    if (errors > 0) ui.warn(`Continuing despite ${plural(errors, "extraction error")} (--ignore-errors); those messages are skipped.`);
  }
  return result;
}

export class ExtractionError extends CliError {
  result: ProjectExtraction;
  constructor(result: ProjectExtraction) {
    const errors = result.diagnostics.filter((d) => d.severity === "error");
    super(`${plural(errors.length, "extraction error")} found.`, {
      exitCode: EXIT.FAILURE,
      code: "extraction_failed",
      hint: "Fix the problems above, or pass --ignore-errors to skip the affected messages.",
    });
    this.result = result;
  }
  toJSON() {
    return this.result.diagnostics.map((d) => ({ ...d, text: formatDiagnostic(d) }));
  }
}

/** Write the source-locale map (`hash -> source`) to the `output` path of the default locale. */
export function writeSourceMap(ctx: Context, unique: UniqueEntry[]): { file: string; changed: boolean } {
  const rel = localePath(ctx.config.output, ctx.config.defaultLocale);
  const map: Record<string, string> = {};
  for (const entry of unique) map[entry.hash] = entry.source;
  return { file: rel, changed: writeJsonMap(path.resolve(ctx.root, rel), map) };
}

export interface SubmitResult {
  jobIds: string[];
  submitted: number;
  total: number;
  cached: number;
}

/** POST entries in chunks of <= 2000. */
export async function submitEntries(
  client: GenericTranslation,
  entries: UniqueEntry[],
  opts: { locales: string[]; sourceLocale: string; branch?: string; force?: boolean },
): Promise<SubmitResult> {
  const result: SubmitResult = { jobIds: [], submitted: entries.length, total: 0, cached: 0 };
  for (const part of chunk(entries, ENTRY_CHUNK)) {
    const res = await client.submitEntries({
      locales: opts.locales,
      sourceLocale: opts.sourceLocale,
      ...(opts.branch ? { branch: opts.branch } : {}),
      ...(opts.force ? { force: true } : {}),
      entries: part.map((e) => ({
        source: e.source,
        dataFormat: e.dataFormat,
        hash: e.hash,
        ...(e.context ? { context: e.context } : {}),
        ...(e.id ? { id: e.id } : {}),
      })),
    });
    if (res.jobId) result.jobIds.push(res.jobId);
    result.total += res.total ?? 0;
    result.cached += res.cached ?? 0;
  }
  return result;
}

/** Wait for jobs with one combined progress bar. Returns the final job records. */
export async function waitForJobs(client: GenericTranslation, jobIds: string[], opts: { timeoutMs: number; label?: string; intervalMs?: number }): Promise<Job[]> {
  if (jobIds.length === 0) return [];
  const bar = progress(opts.label ?? "Translating");
  const latest = new Map<string, Job>();
  const draw = () => {
    let completed = 0;
    let total = 0;
    for (const job of latest.values()) {
      completed += job.completed + job.failed;
      total += job.total;
    }
    bar.update(completed, total);
  };
  const deadline = Date.now() + opts.timeoutMs;
  const jobs: Job[] = [];
  try {
    for (const jobId of jobIds) {
      const job = await client.waitForJob(jobId, {
        timeoutMs: Math.max(1, deadline - Date.now()),
        intervalMs: opts.intervalMs ?? pollInterval(),
        onProgress: (j) => {
          latest.set(jobId, j);
          draw();
        },
      });
      jobs.push(job);
    }
  } catch (err) {
    bar.fail();
    throw err;
  }
  bar.done();
  return jobs;
}

export function pollInterval(): number {
  const fromEnv = Number(process.env.GENERIC_TRANSLATION_POLL_INTERVAL_MS);
  return Number.isFinite(fromEnv) && fromEnv > 0 ? fromEnv : 1500;
}

/** Throw (or warn, with ignoreErrors) when jobs failed outright or had failed items. */
export function checkJobs(jobs: Job[], ignoreErrors?: boolean): { failedItems: number } {
  let failedItems = 0;
  for (const job of jobs) {
    failedItems += job.failed ?? 0;
    if (job.status === "failed") {
      const message = `Job ${job.id} failed${job.error ? `: ${job.error}` : "."}`;
      if (!ignoreErrors) {
        throw new CliError(message, {
          exitCode: EXIT.JOB,
          code: "job_failed",
          hint: "Re-run the command to retry; finished translations are cached. Use --ignore-errors to write what succeeded.",
        });
      }
      ui.warn(message);
    }
  }
  if (failedItems > 0) {
    const message = `${plural(failedItems, "translation")} failed on the server.`;
    if (!ignoreErrors) {
      throw new CliError(message, {
        exitCode: EXIT.JOB,
        code: "job_failed",
        hint: "Re-run the command to retry; finished translations are cached. Use --ignore-errors to write what succeeded.",
      });
    }
    ui.warn(message);
  }
  return { failedItems };
}

export interface DownloadResult {
  /** locale -> full map from the server. */
  maps: Record<string, Record<string, string>>;
}

export async function downloadTranslations(client: GenericTranslation, locales: string[], branch?: string): Promise<DownloadResult> {
  const maps: Record<string, Record<string, string>> = {};
  await Promise.all(
    locales.map(async (locale) => {
      maps[locale] = (await client.getTranslations(locale, branch ? { branch } : undefined)) ?? {};
    }),
  );
  return { maps };
}

export interface LocaleWrite {
  locale: string;
  file: string;
  translated: number;
  missing: number;
  changed: boolean;
}

/** Write one output file per locale, restricted to `hashes` unless `all` is set. */
export function writeLocaleFiles(ctx: Context, maps: Record<string, Record<string, string>>, hashes: string[], opts: { all?: boolean } = {}): LocaleWrite[] {
  const out: LocaleWrite[] = [];
  for (const [locale, full] of Object.entries(maps)) {
    let map: Record<string, string> = {};
    let missing = 0;
    if (opts.all) map = full;
    else {
      for (const hash of hashes) {
        const value = full[hash];
        if (typeof value === "string") map[hash] = value;
        else missing++;
      }
    }
    const rel = localePath(ctx.config.output, locale);
    const changed = writeJsonMap(path.resolve(ctx.root, rel), map);
    out.push({ locale, file: rel, translated: Object.keys(map).length, missing, changed });
  }
  return out.sort((a, b) => a.locale.localeCompare(b.locale));
}

// ---- entries: full flow ------------------------------------------------------------------------

export interface TranslateEntriesResult {
  submitted: number;
  skippedByLock: number;
  cached: number;
  jobIds: string[];
  locales: LocaleWrite[];
}

/**
 * Submit what the lock says is missing, wait, download, and write locale files. If the server
 * turns out to be missing strings the lock believed were done (new branch, wiped project), those
 * are submitted in a second round.
 */
export async function translateEntries(
  ctx: Context,
  client: GenericTranslation,
  unique: UniqueEntry[],
  lock: Lock,
  opts: { locales: string[]; branch?: string; force?: boolean; timeoutMs: number; ignoreErrors?: boolean },
): Promise<TranslateEntriesResult> {
  const { locales, branch } = opts;
  const result: TranslateEntriesResult = { submitted: 0, skippedByLock: 0, cached: 0, jobIds: [], locales: [] };
  if (unique.length === 0) {
    updateLockEntries(lock, unique, locales, () => false);
    return result;
  }

  const submittedHashes = new Set<string>();
  let toSend = opts.force ? unique : pendingEntries(lock, unique, locales);
  result.skippedByLock = unique.length - toSend.length;
  let maps: Record<string, Record<string, string>> = {};

  for (let round = 0; round < 2; round++) {
    if (toSend.length > 0) {
      const spin = spinner(`Submitting ${plural(toSend.length, "message")} for ${plural(locales.length, "locale")}`);
      let submit: SubmitResult;
      try {
        submit = await submitEntries(client, toSend, { locales, sourceLocale: ctx.config.defaultLocale, branch, force: opts.force && round === 0 });
      } catch (err) {
        spin.fail("Submitting messages failed");
        throw err;
      }
      spin.succeed(
        `Submitted ${plural(toSend.length, "message")} ${c.dim(`(${submit.total} to translate, ${submit.cached} cached)`)}`,
      );
      for (const entry of toSend) submittedHashes.add(entry.hash);
      result.submitted += toSend.length;
      result.cached += submit.cached;
      result.jobIds.push(...submit.jobIds);
      const jobs = await waitForJobs(client, submit.jobIds, { timeoutMs: opts.timeoutMs });
      checkJobs(jobs, opts.ignoreErrors);
    }

    maps = (await downloadTranslations(client, locales, branch)).maps;
    const missing = unique.filter((entry) => !submittedHashes.has(entry.hash) && locales.some((locale) => typeof maps[locale]?.[entry.hash] !== "string"));
    if (missing.length === 0) break;
    toSend = missing;
  }

  result.locales = writeLocaleFiles(
    ctx,
    maps,
    unique.map((e) => e.hash),
  );
  updateLockEntries(lock, unique, locales, (hash, locale) => typeof maps[locale]?.[hash] === "string");
  return result;
}

// ---- files -------------------------------------------------------------------------------------

export interface PlannedFile {
  format: FileFormat;
  source: string;
  content: string;
  contentHash: string;
  targets: Record<string, string>;
}

/** Resolve the `files` config into concrete source files and their per-locale output paths. */
export async function planFiles(ctx: Context, locales: string[]): Promise<PlannedFile[]> {
  const planned: PlannedFile[] = [];
  for (const [format, group] of Object.entries(ctx.config.files) as [FileFormat, { include: string[]; exclude?: string[] }][]) {
    const mappings = await mapLocaleFiles(ctx.root, group.include, ctx.config.defaultLocale, group.exclude);
    for (const mapping of mappings) {
      const content = await fs.promises.readFile(path.join(ctx.root, mapping.source), "utf8");
      const targets: Record<string, string> = {};
      for (const locale of locales) targets[locale] = mapping.target(locale);
      planned.push({ format, source: mapping.source, content, contentHash: contentHash(content), targets });
    }
  }
  return planned;
}

export interface FileResult {
  source: string;
  format: FileFormat;
  fileId?: string;
  jobId?: string;
  uploaded: boolean;
  written: string[];
  pending: string[];
}

function targetsExist(ctx: Context, file: PlannedFile, locales: string[]): boolean {
  return locales.every((locale) => fs.existsSync(path.join(ctx.root, file.targets[locale]!)));
}

/** Upload changed source files. Unchanged files (per the lock) with all outputs present are skipped. */
export async function uploadFiles(
  ctx: Context,
  client: GenericTranslation,
  planned: PlannedFile[],
  lock: Lock,
  opts: { locales: string[]; force?: boolean },
): Promise<FileResult[]> {
  const results: FileResult[] = [];
  for (const file of planned) {
    const known = lock.files[file.source];
    const upToDate =
      !opts.force &&
      known &&
      known.contentHash === file.contentHash &&
      known.format === file.format &&
      opts.locales.every((locale) => known.locales.includes(locale));
    if (upToDate && targetsExist(ctx, file, opts.locales)) {
      results.push({ source: file.source, format: file.format, fileId: known.fileId, uploaded: false, written: [], pending: [] });
      continue;
    }
    if (upToDate) {
      // Outputs were deleted locally: re-download from the existing upload.
      results.push({ source: file.source, format: file.format, fileId: known.fileId, uploaded: false, written: [], pending: [...opts.locales] });
      continue;
    }
    const res = await client.uploadFile({
      fileName: file.source,
      fileFormat: file.format,
      content: file.content,
      locales: opts.locales,
      sourceLocale: ctx.config.defaultLocale,
    });
    lock.files[file.source] = { format: file.format, contentHash: file.contentHash, fileId: res.fileId, locales: [] };
    results.push({ source: file.source, format: file.format, fileId: res.fileId, jobId: res.jobId, uploaded: true, written: [], pending: [...opts.locales] });
  }
  return results;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Download every pending locale of every file, polling while the API reports `pending`. */
export async function downloadFiles(
  ctx: Context,
  client: GenericTranslation,
  planned: PlannedFile[],
  results: FileResult[],
  lock: Lock,
  opts: { timeoutMs: number; wait?: boolean },
): Promise<void> {
  const bySource = new Map(planned.map((p) => [p.source, p]));
  const deadline = Date.now() + opts.timeoutMs;
  for (const result of results) {
    const plan = bySource.get(result.source);
    if (!plan || !result.fileId) continue;
    const remaining: string[] = [];
    for (const locale of result.pending) {
      for (;;) {
        const res = await client.downloadFile(result.fileId, locale);
        if (res.status === "ready" && typeof res.content === "string") {
          const rel = plan.targets[locale]!;
          writeIfChanged(path.resolve(ctx.root, rel), res.content);
          result.written.push(rel);
          const record = lock.files[result.source];
          if (record && !record.locales.includes(locale)) record.locales.push(locale);
          break;
        }
        if (opts.wait === false || Date.now() >= deadline) {
          remaining.push(locale);
          break;
        }
        await sleep(pollInterval());
      }
    }
    result.pending = remaining;
  }
}

/** Drop lock records for source files that no longer exist in the config's globs. */
export function pruneLockFiles(lock: Lock, planned: PlannedFile[]): void {
  const keep = new Set(planned.map((p) => p.source));
  for (const key of Object.keys(lock.files)) if (!keep.has(key)) delete lock.files[key];
}
