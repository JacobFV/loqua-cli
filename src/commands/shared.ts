import type { Command } from "commander";
import type { GlobalOptions } from "../context.js";

/** Options every command accepts. */
export function common(cmd: Command, opts: { locales?: boolean } = {}): Command {
  cmd
    .option("-c, --config <path>", "path to generic-translation.config.json (default: nearest one, walking up from the cwd)")
    .option("--cwd <dir>", "run as if started in this directory")
    .option("--api-key <key>", "project API key or session token (overrides GENERIC_TRANSLATION_API_KEY and the stored login)")
    .option("--project-id <id>", "project id (overrides GENERIC_TRANSLATION_PROJECT_ID and the config)")
    .option("--api-url <url>", "API base URL (overrides GENERIC_TRANSLATION_API_URL and the config)")
    .option("--json", "print machine-readable JSON on stdout; human output goes to stderr");
  if (opts.locales) {
    cmd
      .option("-l, --locales <codes>", "comma-separated target locales (overrides the config)")
      .option("--default-locale <code>", "source locale (overrides the config)");
  }
  return cmd;
}

export type Opts<T = object> = GlobalOptions & T;

/** Lists come back either bare or wrapped (`{ items: [...] }`, `{ projects: [...] }`, …). */
export function asList<T>(value: unknown, ...keys: string[]): T[] {
  if (Array.isArray(value)) return value as T[];
  if (value && typeof value === "object") {
    for (const key of [...keys, "items", "data"]) {
      const inner = (value as Record<string, unknown>)[key];
      if (Array.isArray(inner)) return inner as T[];
    }
  }
  return [];
}

/** Single records come back either bare or wrapped (`{ project: {...} }`). */
export function unwrapRecord<T>(value: unknown, key: string): T {
  if (value && typeof value === "object" && key in (value as object)) {
    const inner = (value as Record<string, unknown>)[key];
    if (inner && typeof inner === "object") return inner as T;
  }
  return value as T;
}

export function parseSeconds(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback * 1000;
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new Error(`--timeout must be a positive number of seconds (got "${value}")`);
  return n * 1000;
}

export function splitList(value: string | undefined): string[] | undefined {
  if (value === undefined) return undefined;
  return value
    .split(/[\s,]+/)
    .map((v) => v.trim())
    .filter(Boolean);
}
