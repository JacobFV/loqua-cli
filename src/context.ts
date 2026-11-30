import path from "node:path";
import { DEFAULT_BASE_URL, GenericTranslation } from "@generic-translation/core";
import { loadConfig, parseLocaleList, type LoadedConfig, type GenericTranslationConfig } from "./config.js";
import { readCredentials } from "./credentials.js";
import { loadEnv } from "./env.js";
import { CliError, EXIT } from "./errors.js";
import { apiRequest, type RequestOptions } from "./http.js";

/** Flags shared by every command. */
export interface GlobalOptions {
  cwd?: string;
  config?: string;
  apiKey?: string;
  projectId?: string;
  apiUrl?: string;
  json?: boolean;
  locales?: string | string[];
  defaultLocale?: string;
}

export type TokenSource = "flag" | "env" | "session";

export interface Auth {
  token: string;
  source: TokenSource;
  /** Project API key (`gt-api-…`) vs. dashboard session (`gt-sess-…`). */
  kind: "api-key" | "session";
}

export interface Context {
  cwd: string;
  /** Directory containing generic-translation.config.json; all config paths are relative to it. */
  root: string;
  loaded: LoadedConfig;
  config: GenericTranslationConfig;
  env: Record<string, string | undefined>;
  baseUrl: string;
  auth?: Auth;
  projectId?: string;
}

function tokenKind(token: string): Auth["kind"] {
  return /^(?:gt|lq)-sess-/.test(token) ? "session" : "api-key";
}

/**
 * Resolve config, environment and credentials.
 * Auth order: `--api-key` flag > `GENERIC_TRANSLATION_API_KEY` (process env, then .env.local, then .env) > stored session.
 */
export function resolveContext(opts: GlobalOptions, need: { config?: boolean } = {}): Context {
  const cwd = path.resolve(opts.cwd ?? process.cwd());
  const loaded = loadConfig({ cwd, configPath: opts.config, required: need.config });
  const env = loadEnv([loaded.root, cwd]);

  const config: GenericTranslationConfig = { ...loaded.config };
  if (opts.defaultLocale) {
    const [std] = parseLocaleList(opts.defaultLocale) ?? [];
    if (std) config.defaultLocale = std;
  }
  const localeOverride = parseLocaleList(opts.locales);
  if (localeOverride) config.locales = localeOverride;
  config.locales = config.locales.filter((l) => l !== config.defaultLocale);

  const baseUrl = (opts.apiUrl || env.GENERIC_TRANSLATION_API_URL || config.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");

  let auth: Auth | undefined;
  if (opts.apiKey) auth = { token: opts.apiKey, source: "flag", kind: tokenKind(opts.apiKey) };
  else if (env.GENERIC_TRANSLATION_API_KEY) auth = { token: env.GENERIC_TRANSLATION_API_KEY, source: "env", kind: tokenKind(env.GENERIC_TRANSLATION_API_KEY) };
  else {
    const stored = readCredentials(env);
    if (stored) auth = { token: stored.token, source: "session", kind: tokenKind(stored.token) };
  }

  let projectId = opts.projectId || env.GENERIC_TRANSLATION_PROJECT_ID || config.projectId;
  // A project key only works on its own project, so the API accepts the literal `current`.
  if (!projectId && auth?.kind === "api-key") projectId = "current";

  return { cwd, root: loaded.root, loaded, config, env, baseUrl, auth, projectId };
}

export function requireAuth(ctx: Context): Auth {
  if (!ctx.auth) {
    throw new CliError("Not authenticated.", {
      exitCode: EXIT.AUTH,
      code: "unauthenticated",
      hint: "Pass --api-key, set GENERIC_TRANSLATION_API_KEY (in your shell or .env.local), or run `generic-translation login`.",
    });
  }
  return ctx.auth;
}

export function requireSession(ctx: Context, what: string): Auth {
  const auth = requireAuth(ctx);
  if (auth.kind !== "session") {
    throw new CliError(`${what} needs a user session, but a project API key is in use.`, {
      exitCode: EXIT.AUTH,
      hint: "Run `generic-translation login` and unset GENERIC_TRANSLATION_API_KEY for this command.",
    });
  }
  return auth;
}

export function requireProject(ctx: Context): string {
  if (!ctx.projectId) {
    throw new CliError("No project selected.", {
      exitCode: EXIT.USAGE,
      code: "project_missing",
      hint: "Pass --project-id, set GENERIC_TRANSLATION_PROJECT_ID, or add `projectId` to generic-translation.config.json (`generic-translation init` does this for you).",
    });
  }
  return ctx.projectId;
}

export function requireLocales(ctx: Context): string[] {
  if (ctx.config.locales.length === 0) {
    throw new CliError("No target locales configured.", {
      exitCode: EXIT.USAGE,
      code: "locales_missing",
      hint: 'Add e.g. "locales": ["es", "fr"] to generic-translation.config.json, or pass --locales es,fr.',
    });
  }
  return ctx.config.locales;
}

/** Core API client bound to the resolved project and credentials. */
export function createClient(ctx: Context): GenericTranslation {
  const auth = requireAuth(ctx);
  return new GenericTranslation({
    projectId: requireProject(ctx),
    apiKey: auth.token,
    baseUrl: ctx.baseUrl,
    sourceLocale: ctx.config.defaultLocale,
  });
}

/** Raw authenticated request for routes the core client does not cover. */
export function api<T = unknown>(ctx: Context, pathname: string, opts: Omit<RequestOptions, "baseUrl" | "token"> = {}): Promise<T> {
  return apiRequest<T>(pathname, { ...opts, baseUrl: ctx.baseUrl, token: ctx.auth?.token });
}
