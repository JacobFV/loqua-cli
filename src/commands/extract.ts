import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { messagesCompatible, validateMessage } from "@generic-translation/core";
import { resolveContext, type Context } from "../context.js";
import { CliError, EXIT } from "../errors.js";
import { formatDiagnostic, type Diagnostic, type UniqueEntry } from "../extract/index.js";
import { localePath } from "../paths.js";
import { printDiagnostics, runExtraction, writeJsonMap, writeSourceMap } from "../pipeline.js";
import { c, plural, ui } from "../ui.js";
import { common, type Opts } from "./shared.js";

export async function extract(opts: Opts<{ dryRun?: boolean; ignoreErrors?: boolean; out?: string }>): Promise<void> {
  const ctx = resolveContext(opts);
  // `--out` may be a template (contains [locale]) or one literal file path.
  const literalOut = opts.out && !opts.out.includes("[locale]") ? opts.out : undefined;
  if (opts.out && !literalOut) ctx.config.output = opts.out;
  const result = await runExtraction(ctx, { ignoreErrors: opts.ignoreErrors });

  let file = literalOut ?? localePath(ctx.config.output, ctx.config.defaultLocale);
  let changed = false;
  if (opts.dryRun) {
    ui.info(`Dry run: would write ${plural(result.unique.length, "message")} to ${file}`);
  } else {
    if (literalOut) {
      const map: Record<string, string> = {};
      for (const entry of result.unique) map[entry.hash] = entry.source;
      changed = writeJsonMap(path.resolve(ctx.cwd, literalOut), map);
    } else {
      const written = writeSourceMap(ctx, result.unique);
      file = written.file;
      changed = written.changed;
    }
    ui.success(`${changed ? "Wrote" : "Up to date:"} ${c.bold(file)} ${c.dim(`(${ctx.config.defaultLocale}, ${plural(result.unique.length, "message")})`)}`);
  }
  ui.json({
    locale: ctx.config.defaultLocale,
    file,
    written: !opts.dryRun,
    changed,
    count: result.unique.length,
    filesScanned: result.filesScanned,
    entries: result.unique,
    diagnostics: result.diagnostics,
  });
}

function lineOf(text: string, needle: string): number {
  const index = text.indexOf(needle);
  if (index < 0) return 1;
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** Check translated locale files on disk against the extracted source messages. */
export function checkLocaleFiles(ctx: Context, unique: UniqueEntry[]): { diagnostics: Diagnostic[]; coverage: { locale: string; file: string; exists: boolean; translated: number; missing: number }[] } {
  const diagnostics: Diagnostic[] = [];
  const coverage: { locale: string; file: string; exists: boolean; translated: number; missing: number }[] = [];
  const byHash = new Map(unique.map((e) => [e.hash, e]));
  for (const locale of ctx.config.locales) {
    const rel = localePath(ctx.config.output, locale);
    const abs = path.resolve(ctx.root, rel);
    let text: string;
    try {
      text = fs.readFileSync(abs, "utf8");
    } catch {
      coverage.push({ locale, file: rel, exists: false, translated: 0, missing: unique.length });
      continue;
    }
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch (err) {
      diagnostics.push({ severity: "error", code: "invalid_locale_file", message: `Not valid JSON: ${(err as Error).message}`, file: rel, line: 1, column: 1 });
      continue;
    }
    if (typeof data !== "object" || data === null || Array.isArray(data)) {
      diagnostics.push({ severity: "error", code: "invalid_locale_file", message: "A locale file must be a JSON object of hash -> message.", file: rel, line: 1, column: 1 });
      continue;
    }
    let translated = 0;
    for (const [hash, value] of Object.entries(data)) {
      const at = { file: rel, line: lineOf(text, JSON.stringify(hash)), column: 3 };
      if (typeof value !== "string") {
        diagnostics.push({ ...at, severity: "error", code: "invalid_locale_file", message: `Value for ${hash} must be a string.` });
        continue;
      }
      const source = byHash.get(hash);
      if (!source) {
        diagnostics.push({ ...at, severity: "warning", code: "unknown_hash", message: `${hash} is not used by any source message (stale translation).` });
        continue;
      }
      translated++;
      const valid = validateMessage(value);
      if (!valid.valid) {
        diagnostics.push({ ...at, severity: "error", code: "invalid_translation", message: `Translation of ${JSON.stringify(source.source)} is not valid ICU: ${valid.error ?? "syntax error"}` });
        continue;
      }
      const compat = messagesCompatible(source.source, value);
      if (!compat.ok) {
        diagnostics.push({
          ...at,
          severity: "error",
          code: "incompatible_translation",
          message: `Translation of ${JSON.stringify(source.source)} does not match its source: ${compat.problems.join("; ")}`,
        });
      }
    }
    coverage.push({ locale, file: rel, exists: true, translated, missing: unique.length - translated });
  }
  return { diagnostics, coverage };
}

export async function validate(opts: Opts<{ strict?: boolean }>): Promise<void> {
  const ctx = resolveContext(opts);
  const result = await runExtraction(ctx, { quietDiagnostics: true });
  const locales = checkLocaleFiles(ctx, result.unique);
  const diagnostics = [...result.diagnostics, ...locales.diagnostics];
  const { errors, warnings } = printDiagnostics(diagnostics);

  for (const cov of locales.coverage) {
    if (!cov.exists) ui.dim(`${cov.locale}: ${cov.file} does not exist yet (run \`generic-translation translate\`)`);
    else if (cov.missing > 0) ui.warn(`${cov.locale}: ${plural(cov.missing, "message")} not translated in ${cov.file}`);
    else ui.dim(`${cov.locale}: ${cov.translated}/${result.unique.length} translated`);
  }
  const untranslated = locales.coverage.some((cov) => cov.missing > 0);
  const failed = errors > 0 || (opts.strict && (warnings > 0 || untranslated));

  ui.json({
    ok: !failed,
    errors,
    warnings,
    messages: result.unique.length,
    filesScanned: result.filesScanned,
    coverage: locales.coverage,
    diagnostics: diagnostics.map((d) => ({ ...d, text: formatDiagnostic(d) })),
  });
  if (failed) {
    throw new CliError(`Validation failed: ${plural(errors, "error")}, ${plural(warnings, "warning")}.`, { exitCode: EXIT.FAILURE, code: "validation_failed", jsonReported: true });
  }
  ui.success(`No problems found in ${plural(result.unique.length, "message")}${warnings ? ` (${plural(warnings, "warning")})` : ""}.`);
}

export function registerExtract(program: Command): void {
  common(program.command("extract").alias("generate"), { locales: true })
    .description("scan sources and write the source-locale message map")
    .option("--dry-run", "report what would be written without touching the filesystem")
    .option("--ignore-errors", "skip messages that fail extraction instead of exiting")
    .option("-o, --out <path>", "write to this path instead of the config's `output`")
    .action(extract);

  common(program.command("validate").alias("lint"), { locales: true })
    .description("check messages and existing locale files; exits non-zero on problems (for CI)")
    .option("--strict", "also fail on warnings and untranslated messages")
    .action(validate);
}
