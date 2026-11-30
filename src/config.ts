import fs from "node:fs";
import path from "node:path";
import { isValidLocale, standardizeLocale, DEFAULT_SOURCE_LOCALE } from "@generic-translation/core";
import { CliError, EXIT } from "./errors.js";

export const CONFIG_FILE = "generic-translation.config.json";
export const DEFAULT_OUTPUT = "public/_generic-translation/[locale].json";
export const DEFAULT_SRC = ["src/**/*.{ts,tsx,js,jsx}", "app/**/*.{ts,tsx,js,jsx}"];

export const FILE_FORMATS = [
  "json",
  "yaml",
  "md",
  "mdx",
  "txt",
  "html",
  "srt",
  "po",
  "strings",
  "androidxml",
  "resx",
  "xliff",
  "csv",
] as const;
export type FileFormat = (typeof FILE_FORMATS)[number];

const FORMAT_ALIASES: Record<string, FileFormat> = { yml: "yaml", markdown: "md", text: "txt", htm: "html", xlf: "xliff", xml: "androidxml" };

export interface FileGroupConfig {
  include: string[];
  exclude?: string[];
}

/** `generic-translation.config.json` exactly as written on disk (all fields optional). */
export interface RawConfig {
  $schema?: string;
  projectId?: string;
  baseUrl?: string;
  defaultLocale?: string;
  locales?: string[];
  src?: string[];
  dictionary?: string;
  output?: string;
  publish?: boolean;
  files?: Record<string, FileGroupConfig>;
}

/** Config with defaults applied and values normalized. */
export interface GenericTranslationConfig {
  projectId?: string;
  baseUrl?: string;
  defaultLocale: string;
  locales: string[];
  src: string[];
  dictionary?: string;
  output: string;
  publish: boolean;
  files: Partial<Record<FileFormat, FileGroupConfig>>;
}

export interface LoadedConfig {
  config: GenericTranslationConfig;
  raw: RawConfig;
  /** Absolute path of the config file (may not exist when `exists` is false). */
  path: string;
  /** Directory every relative path in the config resolves against. */
  root: string;
  exists: boolean;
}

export class ConfigError extends CliError {
  problems: string[];
  constructor(file: string, problems: string[]) {
    super(`Invalid ${path.basename(file)}:\n${problems.map((p) => `  - ${p}`).join("\n")}`, {
      exitCode: EXIT.USAGE,
      code: "invalid_config",
      hint: "Fix the fields above, or run `generic-translation configure` to rewrite them.",
    });
    this.problems = problems;
  }
}

/**
 * Standardize first (`en_us` -> `en-US`), then validate: core's `isValidLocale` is strict and
 * rejects underscores, but the spec says such codes standardize. Returns undefined when invalid.
 */
export function toLocale(value: unknown): string | undefined {
  if (typeof value !== "string" || !value.trim()) return undefined;
  let std: string;
  try {
    std = standardizeLocale(value.trim());
  } catch {
    return undefined;
  }
  return isValidLocale(std) ? std : undefined;
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((v) => typeof v === "string" && v.length > 0);
}

/** Validate a raw config object. Returns the normalized config or throws ConfigError listing every problem. */
export function normalizeConfig(input: unknown, file = CONFIG_FILE): GenericTranslationConfig {
  const problems: string[] = [];
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new ConfigError(file, ["the file must contain a JSON object"]);
  }
  const raw = input as Record<string, unknown>;
  const known = new Set(["$schema", "projectId", "baseUrl", "defaultLocale", "locales", "src", "dictionary", "output", "publish", "files"]);
  for (const key of Object.keys(raw)) {
    if (!known.has(key)) problems.push(`unknown field "${key}"`);
  }

  let projectId: string | undefined;
  if (raw.projectId !== undefined) {
    if (typeof raw.projectId !== "string" || !raw.projectId) problems.push(`"projectId" must be a non-empty string`);
    else projectId = raw.projectId;
  }

  let baseUrl: string | undefined;
  if (raw.baseUrl !== undefined) {
    if (typeof raw.baseUrl !== "string" || !/^https?:\/\//.test(raw.baseUrl)) problems.push(`"baseUrl" must be an http(s) URL`);
    else baseUrl = raw.baseUrl.replace(/\/+$/, "");
  }

  let defaultLocale = DEFAULT_SOURCE_LOCALE;
  if (raw.defaultLocale !== undefined) {
    const std = toLocale(raw.defaultLocale);
    if (!std) problems.push(`"defaultLocale" must be a valid BCP 47 locale (got ${JSON.stringify(raw.defaultLocale)})`);
    else defaultLocale = std;
  }

  let locales: string[] = [];
  if (raw.locales !== undefined) {
    if (!Array.isArray(raw.locales)) problems.push(`"locales" must be an array of locale codes`);
    else {
      const seen = new Set<string>();
      for (const value of raw.locales) {
        const std = toLocale(value);
        if (!std) {
          problems.push(`"locales" contains an invalid locale: ${JSON.stringify(value)}`);
          continue;
        }
        if (!seen.has(std)) seen.add(std);
      }
      locales = [...seen];
    }
  }

  let src = DEFAULT_SRC;
  if (raw.src !== undefined) {
    if (typeof raw.src === "string" && raw.src) src = [raw.src];
    else if (isStringArray(raw.src)) src = raw.src;
    else problems.push(`"src" must be an array of glob patterns`);
  }

  let dictionary: string | undefined;
  if (raw.dictionary !== undefined) {
    if (typeof raw.dictionary !== "string" || !raw.dictionary) problems.push(`"dictionary" must be a path to a JSON file`);
    else dictionary = raw.dictionary;
  }

  let output = DEFAULT_OUTPUT;
  if (raw.output !== undefined) {
    if (typeof raw.output !== "string" || !raw.output.includes("[locale]")) {
      problems.push(`"output" must be a path containing the "[locale]" placeholder, e.g. "${DEFAULT_OUTPUT}"`);
    } else output = raw.output;
  }

  let publish = false;
  if (raw.publish !== undefined) {
    if (typeof raw.publish !== "boolean") problems.push(`"publish" must be true or false`);
    else publish = raw.publish;
  }

  const files: Partial<Record<FileFormat, FileGroupConfig>> = {};
  if (raw.files !== undefined) {
    if (typeof raw.files !== "object" || raw.files === null || Array.isArray(raw.files)) {
      problems.push(`"files" must be an object keyed by file format`);
    } else {
      for (const [key, value] of Object.entries(raw.files as Record<string, unknown>)) {
        const format = (FILE_FORMATS as readonly string[]).includes(key) ? (key as FileFormat) : FORMAT_ALIASES[key];
        if (!format) {
          problems.push(`"files.${key}" is not a supported format (use one of: ${FILE_FORMATS.join(", ")})`);
          continue;
        }
        const group = value as { include?: unknown; exclude?: unknown } | null;
        if (typeof group !== "object" || group === null || !isStringArray(group.include) || group.include.length === 0) {
          problems.push(`"files.${key}.include" must be a non-empty array of glob patterns`);
          continue;
        }
        for (const pattern of group.include) {
          if (!pattern.includes("[locale]")) {
            problems.push(`"files.${key}.include" pattern "${pattern}" must contain the "[locale]" placeholder`);
          }
        }
        if (group.exclude !== undefined && !isStringArray(group.exclude)) {
          problems.push(`"files.${key}.exclude" must be an array of glob patterns`);
          continue;
        }
        const existing = files[format];
        files[format] = {
          include: [...(existing?.include ?? []), ...group.include],
          ...(group.exclude || existing?.exclude ? { exclude: [...(existing?.exclude ?? []), ...((group.exclude as string[]) ?? [])] } : {}),
        };
      }
    }
  }

  if (problems.length > 0) throw new ConfigError(file, problems);
  locales = locales.filter((l) => l !== defaultLocale);
  return { projectId, baseUrl, defaultLocale, locales, src, dictionary, output, publish, files };
}

/** Walk up from `cwd` looking for generic-translation.config.json. */
export function findConfig(cwd: string): string | undefined {
  let dir = path.resolve(cwd);
  for (;;) {
    const candidate = path.join(dir, CONFIG_FILE);
    if (fs.existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

/**
 * Load the config. With an explicit path the file must exist; otherwise the nearest
 * generic-translation.config.json is used and, when none exists, defaults rooted at `cwd`.
 */
export function loadConfig(opts: { cwd: string; configPath?: string; required?: boolean }): LoadedConfig {
  const cwd = path.resolve(opts.cwd);
  let file: string | undefined;
  if (opts.configPath) {
    file = path.resolve(cwd, opts.configPath);
    if (!fs.existsSync(file)) {
      throw new CliError(`Config file not found: ${file}`, { exitCode: EXIT.USAGE, code: "config_not_found" });
    }
  } else {
    file = findConfig(cwd);
  }
  if (!file) {
    if (opts.required) {
      throw new CliError(`No ${CONFIG_FILE} found in ${cwd} or any parent directory.`, {
        exitCode: EXIT.USAGE,
        code: "config_not_found",
        hint: "Run `generic-translation init` to create one.",
      });
    }
    return { config: normalizeConfig({}), raw: {}, path: path.join(cwd, CONFIG_FILE), root: cwd, exists: false };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    throw new CliError(`Could not parse ${file}: ${(err as Error).message}`, { exitCode: EXIT.USAGE, code: "invalid_config" });
  }
  return { config: normalizeConfig(parsed, file), raw: parsed as RawConfig, path: file, root: path.dirname(file), exists: true };
}

const KEY_ORDER: (keyof RawConfig)[] = ["$schema", "projectId", "baseUrl", "defaultLocale", "locales", "src", "dictionary", "output", "publish", "files"];

export function writeConfig(file: string, raw: RawConfig): void {
  const ordered: Record<string, unknown> = {};
  for (const key of KEY_ORDER) if (raw[key] !== undefined) ordered[key] = raw[key];
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(ordered, null, 2) + "\n");
}

/** Parse a `--locales es,fr ja` style value into standardized codes. */
export function parseLocaleList(value: string | string[] | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  const parts = (Array.isArray(value) ? value : [value]).flatMap((v) => v.split(/[\s,]+/)).filter(Boolean);
  const out: string[] = [];
  for (const part of parts) {
    const std = toLocale(part);
    if (!std) {
      throw new CliError(`"${part}" is not a valid locale code.`, {
        exitCode: EXIT.USAGE,
        hint: "Use BCP 47 codes such as es, fr-CA or zh-Hans. Run `generic-translation locales` to browse supported locales.",
      });
    }
    if (!out.includes(std)) out.push(std);
  }
  return out;
}
