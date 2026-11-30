import type { Command } from "commander";
import type { Job } from "@generic-translation/core";
import { api, createClient, requireLocales, requireProject, resolveContext, type Context } from "../context.js";
import { CliError, EXIT } from "../errors.js";
import { detectBranch } from "../git.js";
import { LOCK_FILE, lockPath, pendingEntries, readLock, writeLock, type Lock } from "../lock.js";
import {
  checkJobs,
  downloadFiles,
  downloadTranslations,
  planFiles,
  pruneLockFiles,
  runExtraction,
  submitEntries,
  translateEntries,
  uploadFiles,
  waitForJobs,
  writeLocaleFiles,
  writeSourceMap,
  type FileResult,
  type PlannedFile,
} from "../pipeline.js";
import { updateLockEntries } from "../lock.js";
import { c, plural, spinner, ui } from "../ui.js";
import { asList, common, parseSeconds, type Opts } from "./shared.js";

interface PipelineFlags {
  dryRun?: boolean;
  force?: boolean;
  publish?: boolean;
  branch?: string;
  timeout?: string;
  ignoreErrors?: boolean;
  /** commander sets `files: false` for --no-files */
  files?: boolean;
}

const DEFAULT_TIMEOUT_S = 600;

function resolveBranch(ctx: Context, flag: string | undefined): string | undefined {
  return flag || detectBranch(ctx.root, ctx.env);
}

function loadLock(ctx: Context): { file: string; lock: Lock } {
  const file = lockPath(ctx.loaded.path);
  return { file, lock: readLock(file, ctx.projectId) };
}

function describeFiles(results: FileResult[]): void {
  const uploaded = results.filter((r) => r.uploaded).length;
  const written = results.reduce((n, r) => n + r.written.length, 0);
  const pending = results.reduce((n, r) => n + r.pending.length, 0);
  if (results.length === 0) return;
  ui.success(
    `Files: ${plural(results.length, "source file")}, ${uploaded} uploaded, ${results.length - uploaded} unchanged, ${plural(written, "translated file")} written`,
  );
  if (pending > 0) ui.warn(`${plural(pending, "file translation")} still pending on the server; run \`generic-translation download\` later.`);
}

async function publishNow(ctx: Context, locales?: string[]): Promise<{ published: string[]; version?: string | number }> {
  const spin = spinner("Publishing to the CDN");
  try {
    const res = await createClient(ctx).publish(locales && locales.length > 0 ? { locales } : undefined);
    const published = res.published ?? [];
    spin.succeed(`Published ${plural(published.length, "locale")} to the CDN${published.length ? ` ${c.dim(`(${published.join(", ")})`)}` : ""}`);
    return res;
  } catch (err) {
    spin.fail("Publishing failed");
    throw err;
  }
}

// ---- translate -----------------------------------------------------------------------------------

export async function translate(opts: Opts<PipelineFlags>): Promise<void> {
  const ctx = resolveContext(opts);
  const timeoutMs = parseSeconds(opts.timeout, DEFAULT_TIMEOUT_S);
  const locales = requireLocales(ctx);
  const branch = resolveBranch(ctx, opts.branch);
  const withFiles = opts.files !== false && Object.keys(ctx.config.files).length > 0;

  const extraction = await runExtraction(ctx, { ignoreErrors: opts.ignoreErrors });
  const { file: lockFile, lock } = loadLock(ctx);
  const planned: PlannedFile[] = withFiles ? await planFiles(ctx, locales) : [];

  if (opts.dryRun) {
    const pending = opts.force ? extraction.unique : pendingEntries(lock, extraction.unique, locales);
    const changedFiles = planned.filter((p) => opts.force || lock.files[p.source]?.contentHash !== p.contentHash);
    ui.info(`Dry run: nothing was sent or written.`);
    ui.log(`  messages:  ${extraction.unique.length} total, ${pending.length} to submit, ${extraction.unique.length - pending.length} unchanged (per ${LOCK_FILE})`);
    ui.log(`  locales:   ${locales.join(", ")}`);
    if (branch) ui.log(`  branch:    ${branch}`);
    if (withFiles) ui.log(`  files:     ${planned.length} matched, ${changedFiles.length} to upload`);
    ui.json({
      dryRun: true,
      locales,
      branch: branch ?? null,
      messages: { total: extraction.unique.length, pending: pending.length, entries: pending },
      files: planned.map((p) => ({ source: p.source, format: p.format, changed: changedFiles.includes(p), targets: p.targets })),
      diagnostics: extraction.diagnostics,
    });
    return;
  }

  const client = createClient(ctx);
  lock.projectId = ctx.projectId;
  const source = writeSourceMap(ctx, extraction.unique);

  const entries = await translateEntries(ctx, client, extraction.unique, lock, {
    locales,
    branch,
    force: opts.force,
    timeoutMs,
    ignoreErrors: opts.ignoreErrors,
  });
  // Persist progress on entries before files, so a later failure does not lose it.
  writeLock(lockFile, lock);

  let missingTotal = 0;
  for (const written of entries.locales) {
    missingTotal += written.missing;
    const status = written.missing > 0 ? c.yellow(`${written.missing} missing`) : written.changed ? c.green("updated") : c.dim("unchanged");
    ui.log(`  ${c.bold(written.locale.padEnd(8))} ${written.file}  ${c.dim(`${written.translated} messages`)}  ${status}`);
  }
  if (extraction.unique.length > 0 && entries.submitted === 0) ui.dim(`  nothing new to submit (${entries.skippedByLock} unchanged per ${LOCK_FILE})`);

  let fileResults: FileResult[] = [];
  if (withFiles) {
    const spin = spinner(`Processing ${plural(planned.length, "file")}`);
    try {
      fileResults = await uploadFiles(ctx, client, planned, lock, { locales, force: opts.force });
      pruneLockFiles(lock, planned);
      spin.stop();
      const jobIds = fileResults.map((r) => r.jobId).filter((id): id is string => Boolean(id));
      const jobs = await waitForJobs(client, jobIds, { timeoutMs, label: "Translating files" });
      checkJobs(jobs, opts.ignoreErrors);
      await downloadFiles(ctx, client, planned, fileResults, lock, { timeoutMs });
    } catch (err) {
      spin.stop();
      writeLock(lockFile, lock);
      throw err;
    }
    writeLock(lockFile, lock);
    describeFiles(fileResults);
  }

  if (missingTotal > 0) {
    const message = `${plural(missingTotal, "translation")} missing after the job finished.`;
    if (!opts.ignoreErrors) {
      throw new CliError(message, {
        exitCode: EXIT.JOB,
        code: "translations_missing",
        hint: "Re-run `generic-translation translate` to retry, or pass --ignore-errors to accept partial output.",
      });
    }
    ui.warn(message);
  }

  let published: string[] | undefined;
  if (opts.publish ?? ctx.config.publish) published = (await publishNow(ctx, locales)).published;

  ui.success(`Done. ${plural(extraction.unique.length, "message")} × ${plural(locales.length, "locale")}.`);
  ui.json({
    projectId: ctx.projectId,
    branch: branch ?? null,
    locales,
    source: { locale: ctx.config.defaultLocale, file: source.file, changed: source.changed, messages: extraction.unique.length },
    submitted: entries.submitted,
    unchanged: entries.skippedByLock,
    cached: entries.cached,
    jobIds: [...entries.jobIds, ...fileResults.map((r) => r.jobId).filter(Boolean)],
    outputs: entries.locales,
    files: fileResults,
    published: published ?? null,
    diagnostics: extraction.diagnostics,
  });
}

// ---- upload --------------------------------------------------------------------------------------

export async function upload(opts: Opts<PipelineFlags>): Promise<void> {
  const ctx = resolveContext(opts);
  const locales = requireLocales(ctx);
  const branch = resolveBranch(ctx, opts.branch);
  const withFiles = opts.files !== false && Object.keys(ctx.config.files).length > 0;
  const extraction = await runExtraction(ctx, { ignoreErrors: opts.ignoreErrors });
  const { file: lockFile, lock } = loadLock(ctx);
  const pending = opts.force ? extraction.unique : pendingEntries(lock, extraction.unique, locales);
  const planned = withFiles ? await planFiles(ctx, locales) : [];

  if (opts.dryRun) {
    ui.info(`Dry run: would submit ${plural(pending.length, "message")} and consider ${plural(planned.length, "file")}.`);
    ui.json({ dryRun: true, pending: pending.length, files: planned.map((p) => p.source) });
    return;
  }

  const client = createClient(ctx);
  lock.projectId = ctx.projectId;
  writeSourceMap(ctx, extraction.unique);
  const jobIds: string[] = [];
  let total = 0;
  let cached = 0;
  if (pending.length > 0) {
    const spin = spinner(`Submitting ${plural(pending.length, "message")}`);
    try {
      const res = await submitEntries(client, pending, { locales, sourceLocale: ctx.config.defaultLocale, branch, force: opts.force });
      jobIds.push(...res.jobIds);
      total = res.total;
      cached = res.cached;
      spin.succeed(`Submitted ${plural(pending.length, "message")} ${c.dim(`(${res.total} to translate, ${res.cached} cached)`)}`);
    } catch (err) {
      spin.fail("Submitting messages failed");
      throw err;
    }
  } else {
    ui.info(`No new messages to submit (${extraction.unique.length} unchanged per ${LOCK_FILE}).`);
  }

  let fileResults: FileResult[] = [];
  if (withFiles) {
    fileResults = await uploadFiles(ctx, client, planned, lock, { locales, force: opts.force });
    pruneLockFiles(lock, planned);
    writeLock(lockFile, lock);
    for (const r of fileResults) if (r.jobId) jobIds.push(r.jobId);
    ui.success(`Files: ${fileResults.filter((r) => r.uploaded).length} uploaded, ${fileResults.filter((r) => !r.uploaded).length} unchanged`);
  }

  for (const id of jobIds) ui.log(`  job ${c.bold(id)}`);
  if (jobIds.length > 0) {
    ui.dim(`Check progress with \`generic-translation status ${jobIds[0]}\`, then fetch results with \`generic-translation download --job ${jobIds.join(" --job ")}\`.`);
  }
  ui.json({ projectId: ctx.projectId, branch: branch ?? null, locales, jobIds, submitted: pending.length, total, cached, files: fileResults });
}

// ---- status --------------------------------------------------------------------------------------

function jobLine(job: Job): string[] {
  const color = job.status === "completed" ? c.green : job.status === "failed" ? c.red : c.yellow;
  const pct = job.total > 0 ? `${Math.round(((job.completed + job.failed) / job.total) * 100)}%` : "-";
  return [job.id, job.type, color(job.status), `${job.completed}/${job.total}`, pct, job.failed ? c.red(String(job.failed)) : "0", job.createdAt ?? ""];
}

export async function status(jobId: string | undefined, opts: Opts<{ watch?: boolean; timeout?: string; limit?: string }>): Promise<void> {
  const ctx = resolveContext(opts);
  const client = createClient(ctx);
  if (jobId) {
    let job = await client.getJob(jobId);
    if (opts.watch && job.status !== "completed" && job.status !== "failed") {
      [job] = (await waitForJobs(client, [jobId], { timeoutMs: parseSeconds(opts.timeout, DEFAULT_TIMEOUT_S), label: `Job ${jobId}` })) as [Job];
    }
    ui.table([jobLine(job)], { head: ["JOB", "TYPE", "STATUS", "DONE", "%", "FAILED", "CREATED"] });
    if (job.error) ui.error(job.error);
    ui.json(job);
    if (job.status === "failed") throw new CliError(`Job ${job.id} failed.`, { exitCode: EXIT.JOB, code: "job_failed" });
    return;
  }

  const projectId = encodeURIComponent(requireProject(ctx));
  const [jobsRaw, stats] = await Promise.all([
    api(ctx, `/v1/projects/${projectId}/jobs`, { query: { limit: opts.limit ?? 10 } }),
    api<{ strings?: number; locales?: { locale: string; translated: number; approved: number; total: number; percent: number }[]; lastPublishedAt?: string | null; files?: number }>(
      ctx,
      `/v1/projects/${projectId}/stats`,
    ).catch(() => undefined),
  ]);
  const jobs = asList<Job>(jobsRaw, "jobs");
  if (stats) {
    ui.heading(`Project ${ctx.projectId}`);
    ui.log(`  ${stats.strings ?? 0} strings, ${stats.files ?? 0} files, last published ${stats.lastPublishedAt ?? "never"}`);
    if (stats.locales?.length) {
      ui.log();
      ui.table(
        stats.locales.map((l) => [l.locale, `${l.translated}/${l.total}`, `${Math.round(l.percent)}%`, String(l.approved)]),
        { head: ["LOCALE", "TRANSLATED", "%", "APPROVED"] },
      );
    }
    ui.log();
  }
  if (jobs.length === 0) ui.dim("No jobs yet.");
  else ui.table(jobs.map(jobLine), { head: ["JOB", "TYPE", "STATUS", "DONE", "%", "FAILED", "CREATED"] });
  ui.json({ projectId: ctx.projectId, stats: stats ?? null, jobs });
}

// ---- download ------------------------------------------------------------------------------------

export async function download(opts: Opts<{ job?: string[]; all?: boolean; branch?: string; timeout?: string; files?: boolean; ignoreErrors?: boolean }>): Promise<void> {
  const ctx = resolveContext(opts);
  const locales = requireLocales(ctx);
  const branch = resolveBranch(ctx, opts.branch);
  const timeoutMs = parseSeconds(opts.timeout, DEFAULT_TIMEOUT_S);
  const client = createClient(ctx);
  const { file: lockFile, lock } = loadLock(ctx);
  lock.projectId = ctx.projectId;

  if (opts.job?.length) {
    const jobs = await waitForJobs(client, opts.job, { timeoutMs, label: "Waiting for jobs" });
    checkJobs(jobs, opts.ignoreErrors);
  }

  const extraction = await runExtraction(ctx, { ignoreErrors: true });
  const spin = spinner(`Downloading ${plural(locales.length, "locale")}`);
  let maps: Record<string, Record<string, string>>;
  try {
    maps = (await downloadTranslations(client, locales, branch)).maps;
  } catch (err) {
    spin.fail("Download failed");
    throw err;
  }
  spin.stop();
  const outputs = writeLocaleFiles(
    ctx,
    maps,
    extraction.unique.map((e) => e.hash),
    { all: opts.all },
  );
  if (!opts.all) updateLockEntries(lock, extraction.unique, locales, (hash, locale) => typeof maps[locale]?.[hash] === "string");
  for (const written of outputs) {
    const state = written.missing > 0 ? c.yellow(`${written.missing} missing`) : written.changed ? c.green("updated") : c.dim("unchanged");
    ui.log(`  ${c.bold(written.locale.padEnd(8))} ${written.file}  ${c.dim(`${written.translated} messages`)}  ${state}`);
  }

  const fileResults: FileResult[] = [];
  if (opts.files !== false && Object.keys(ctx.config.files).length > 0) {
    const planned = await planFiles(ctx, locales);
    for (const plan of planned) {
      const record = lock.files[plan.source];
      if (!record) {
        ui.warn(`${plan.source} has not been uploaded yet; run \`generic-translation upload\` or \`generic-translation translate\`.`);
        continue;
      }
      if (record.contentHash !== plan.contentHash) ui.warn(`${plan.source} changed since it was uploaded; downloading translations of the uploaded version.`);
      fileResults.push({ source: plan.source, format: plan.format, fileId: record.fileId, uploaded: false, written: [], pending: [...locales] });
    }
    await downloadFiles(ctx, client, planned, fileResults, lock, { timeoutMs, wait: Boolean(opts.job?.length) });
    describeFiles(fileResults);
  }
  writeLock(lockFile, lock);
  ui.success(`Downloaded ${plural(locales.length, "locale")}.`);
  ui.json({ projectId: ctx.projectId, branch: branch ?? null, locales, outputs, files: fileResults });
}

// ---- publish -------------------------------------------------------------------------------------

export async function publish(opts: Opts): Promise<void> {
  const ctx = resolveContext(opts);
  const res = await publishNow(ctx, opts.locales ? ctx.config.locales : undefined);
  ui.json({ projectId: ctx.projectId, ...res });
}

function pipelineFlags(cmd: Command): Command {
  return cmd
    .option("--dry-run", "show what would be sent without calling the API or writing files")
    .option("--force", `ignore ${LOCK_FILE} and ask the API to re-translate everything`)
    .option("--branch <name>", "branch to store translations under (default: current git branch)")
    .option("--ignore-errors", "keep going past extraction errors and failed translations")
    .option("--no-files", "skip the `files` section of the config");
}

export function registerTranslate(program: Command): void {
  pipelineFlags(common(program.command("translate"), { locales: true }))
    .description("extract, translate, and write locale files (the one command you need)")
    .option("--publish", "publish to the CDN afterwards (default: `publish` in the config)")
    .option("--no-publish", "do not publish even if the config says so")
    .option("--timeout <seconds>", "how long to wait for translation jobs", String(DEFAULT_TIMEOUT_S))
    .action(translate);

  pipelineFlags(common(program.command("upload"), { locales: true }))
    .description("extract and submit for translation without waiting; prints the job id")
    .action(upload);

  common(program.command("status [jobId]"))
    .description("show one job, or the project's recent jobs and translation coverage")
    .option("-w, --watch", "wait until the job finishes")
    .option("--timeout <seconds>", "how long --watch waits", String(DEFAULT_TIMEOUT_S))
    .option("--limit <n>", "number of recent jobs to list", "10")
    .action(status);

  common(program.command("download"), { locales: true })
    .description("download translations and write locale files")
    .option("--job <id>", "wait for this job first (repeatable)", (value: string, prev: string[] = []) => [...prev, value])
    .option("--all", "write every translation the project has, not only messages found in source")
    .option("--branch <name>", "branch to read translations from (default: current git branch)")
    .option("--timeout <seconds>", "how long to wait for --job", String(DEFAULT_TIMEOUT_S))
    .option("--ignore-errors", "write what is available even if a job failed")
    .option("--no-files", "skip the `files` section of the config")
    .action(download);

  common(program.command("publish"), { locales: true })
    .description("publish the latest translations to the CDN")
    .action(publish);
}
