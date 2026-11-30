import fs from "node:fs";
import type { Command } from "commander";
import { getLocaleProperties, SUPPORTED_LOCALES } from "@generic-translation/core";
import { CONFIG_FILE, normalizeConfig, parseLocaleList, writeConfig, type RawConfig } from "../config.js";
import { api, requireAuth, requireProject, requireSession, resolveContext } from "../context.js";
import { CliError, EXIT } from "../errors.js";
import { ask, canPrompt, confirm } from "../prompt.js";
import { c, plural, ui } from "../ui.js";
import { asList, common, splitList, unwrapRecord, type Opts } from "./shared.js";

// ---- configure -----------------------------------------------------------------------------------

interface ConfigureFlags {
  addLocale?: string;
  removeLocale?: string;
  src?: string;
  output?: string;
  dictionary?: string;
  publish?: boolean;
  baseUrl?: string;
  show?: boolean;
}

export async function configure(opts: Opts<ConfigureFlags>): Promise<void> {
  const ctx = resolveContext({ ...opts, locales: undefined, defaultLocale: undefined, projectId: undefined }, { config: true });
  const raw: RawConfig = { ...ctx.loaded.raw };
  const flagged =
    [opts.projectId, opts.defaultLocale, opts.locales, opts.addLocale, opts.removeLocale, opts.src, opts.output, opts.dictionary, opts.publish, opts.baseUrl].some(
      (v) => v !== undefined,
    );

  if (opts.show || (!flagged && (!canPrompt() || opts.json))) {
    ui.log(JSON.stringify(raw, null, 2));
    ui.json({ configPath: ctx.loaded.path, config: raw, resolved: ctx.loaded.config });
    return;
  }

  if (!flagged) {
    raw.defaultLocale = parseLocaleList(await ask("Source locale?", { default: raw.defaultLocale ?? "en" }))![0];
    raw.locales = parseLocaleList(await ask("Target locales (comma separated)?", { default: (raw.locales ?? []).join(", ") })) ?? [];
    raw.src = splitList(await ask("Source globs (comma separated)?", { default: (raw.src ?? ctx.loaded.config.src).join(", ") }));
    raw.output = await ask("Output path template?", { default: raw.output ?? ctx.loaded.config.output });
    const projectId = await ask("Project id?", { default: raw.projectId ?? "" });
    if (projectId) raw.projectId = projectId;
    raw.publish = await confirm("Publish to the CDN after each `generic-translation translate`?", raw.publish ?? false);
  } else {
    if (opts.projectId) raw.projectId = opts.projectId;
    if (opts.baseUrl) raw.baseUrl = opts.baseUrl;
    if (opts.defaultLocale) raw.defaultLocale = parseLocaleList(opts.defaultLocale)![0];
    if (opts.locales !== undefined) raw.locales = parseLocaleList(opts.locales);
    const add = parseLocaleList(opts.addLocale) ?? [];
    const remove = parseLocaleList(opts.removeLocale) ?? [];
    if (add.length || remove.length) {
      const current = parseLocaleList(raw.locales ?? []) ?? [];
      raw.locales = [...current, ...add.filter((l) => !current.includes(l))].filter((l) => !remove.includes(l));
    }
    if (opts.src) raw.src = splitList(opts.src);
    if (opts.output) raw.output = opts.output;
    if (opts.dictionary) raw.dictionary = opts.dictionary;
    if (opts.publish !== undefined) raw.publish = opts.publish;
  }

  normalizeConfig(raw, ctx.loaded.path);
  writeConfig(ctx.loaded.path, raw);
  ui.success(`Updated ${ctx.loaded.path}`);
  ui.json({ configPath: ctx.loaded.path, config: raw });
}

// ---- keys ----------------------------------------------------------------------------------------

interface KeyRecord {
  id: string;
  name: string;
  permissions?: string[];
  createdAt?: string;
  lastUsedAt?: string | null;
  key?: string;
  prefix?: string;
}

export async function keysCreate(opts: Opts<{ name?: string; permissions?: string }>): Promise<void> {
  const ctx = resolveContext(opts);
  requireAuth(ctx);
  const projectId = requireProject(ctx);
  const permissions = splitList(opts.permissions);
  const res = await api<KeyRecord>(ctx, `/v1/projects/${encodeURIComponent(projectId)}/keys`, {
    method: "POST",
    body: { name: opts.name ?? "CLI key", ...(permissions ? { permissions } : {}) },
  });
  ui.success(`Created key ${c.bold(res.name ?? opts.name ?? "")} ${c.dim(res.id ?? "")}`);
  if (res.key) {
    ui.log();
    ui.log(`  ${c.bold(res.key)}`);
    ui.log();
    ui.warn("This is the only time the key is shown. Store it as GENERIC_TRANSLATION_API_KEY (for example in .env.local or your CI secrets).");
  }
  ui.json(res);
}

export async function keysList(opts: Opts): Promise<void> {
  const ctx = resolveContext(opts);
  requireAuth(ctx);
  const projectId = requireProject(ctx);
  const keys = asList<KeyRecord>(await api(ctx, `/v1/projects/${encodeURIComponent(projectId)}/keys`), "keys");
  if (keys.length === 0) ui.dim("No API keys.");
  else {
    ui.table(
      keys.map((k) => [k.id, k.name, (k.permissions ?? []).join(","), k.createdAt ?? "", k.lastUsedAt ?? "never"]),
      { head: ["KEY", "NAME", "PERMISSIONS", "CREATED", "LAST USED"] },
    );
  }
  ui.json(keys);
}

export async function keysRevoke(keyId: string, opts: Opts): Promise<void> {
  const ctx = resolveContext(opts);
  requireAuth(ctx);
  const projectId = requireProject(ctx);
  await api(ctx, `/v1/projects/${encodeURIComponent(projectId)}/keys/${encodeURIComponent(keyId)}`, { method: "DELETE" });
  ui.success(`Revoked ${keyId}`);
  ui.json({ ok: true, revoked: keyId });
}

// ---- projects ------------------------------------------------------------------------------------

interface Org {
  id: string;
  name: string;
  role?: string;
}
interface Project {
  id: string;
  orgId: string;
  name: string;
  defaultLocale: string;
  locales: string[];
}

export async function projectsList(opts: Opts<{ org?: string }>): Promise<void> {
  const ctx = resolveContext(opts);
  const auth = requireAuth(ctx);
  let projects: Project[];
  if (auth.kind === "api-key") {
    projects = [await api<Project>(ctx, `/v1/projects/${encodeURIComponent(ctx.projectId ?? "current")}`)];
  } else {
    const me = await api<{ orgs?: Org[] }>(ctx, "/v1/me");
    const orgs = asList<Org>(me.orgs).filter((o) => !opts.org || o.id === opts.org || o.name === opts.org);
    const lists = await Promise.all(orgs.map((org) => api(ctx, `/v1/orgs/${encodeURIComponent(org.id)}/projects`)));
    projects = lists.flatMap((list) => asList<Project>(list, "projects"));
  }
  if (projects.length === 0) ui.dim("No projects yet. Create one with `generic-translation projects create <name>`.");
  else {
    ui.table(
      projects.map((p) => [p.id === ctx.projectId ? c.green(p.id) : p.id, p.name, p.defaultLocale, (p.locales ?? []).join(","), p.orgId ?? ""]),
      { head: ["PROJECT", "NAME", "SOURCE", "LOCALES", "ORG"] },
    );
  }
  ui.json(projects);
}

export async function projectsCreate(name: string, opts: Opts<{ org?: string; save?: boolean }>): Promise<void> {
  const ctx = resolveContext(opts);
  requireSession(ctx, "Creating a project");
  const me = await api<{ orgs?: Org[] }>(ctx, "/v1/me");
  const orgs = asList<Org>(me.orgs);
  const org = opts.org ? orgs.find((o) => o.id === opts.org || o.name === opts.org) : orgs[0];
  if (!org) {
    throw new CliError(opts.org ? `Organization "${opts.org}" not found.` : "Your account does not belong to any organization.", { exitCode: EXIT.USAGE });
  }
  const project = unwrapRecord<Project>(
    await api(ctx, `/v1/orgs/${encodeURIComponent(org.id)}/projects`, {
      method: "POST",
      body: { name, defaultLocale: ctx.config.defaultLocale, ...(ctx.config.locales.length ? { locales: ctx.config.locales } : {}) },
    }),
    "project",
  );
  ui.success(`Created project ${c.bold(project.name)} ${c.dim(`(${project.id})`)} in ${org.name}`);
  if (opts.save) {
    const raw: RawConfig = { ...ctx.loaded.raw, projectId: project.id };
    writeConfig(ctx.loaded.path, raw);
    ui.success(`Saved projectId to ${ctx.loaded.exists ? ctx.loaded.path : CONFIG_FILE}`);
  } else {
    ui.dim(`Use it with --project-id ${project.id}, GENERIC_TRANSLATION_PROJECT_ID, or "projectId" in ${CONFIG_FILE}.`);
  }
  ui.json(project);
}

// ---- locales -------------------------------------------------------------------------------------

export async function locales(opts: Opts<{ search?: string; configured?: boolean }>): Promise<void> {
  const ctx = resolveContext(opts);
  const configured = new Set([ctx.config.defaultLocale, ...ctx.config.locales]);
  const query = opts.search?.toLowerCase();
  const codes = opts.configured ? [...configured] : SUPPORTED_LOCALES;
  const rows = codes
    .map((code) => {
      const p = getLocaleProperties(code);
      return { code: p.code, name: p.name, nativeName: p.nativeName, direction: p.direction, emoji: p.emoji, configured: configured.has(p.code) || configured.has(code) };
    })
    .filter((row) => !query || [row.code, row.name, row.nativeName].some((v) => v.toLowerCase().includes(query)));
  ui.table(
    rows.map((r) => [
      r.configured ? c.green(r.code) : r.code,
      r.name,
      r.nativeName,
      r.direction === "rtl" ? "rtl" : "",
      r.code === ctx.config.defaultLocale ? c.dim("source") : r.configured ? c.dim("target") : "",
    ]),
    { head: ["CODE", "NAME", "NATIVE NAME", "DIR", ""] },
  );
  ui.dim(`${plural(rows.length, "locale")}. Any valid BCP 47 code works; these are the common ones.`);
  ui.json(rows);
}

// ---- api -----------------------------------------------------------------------------------------

export async function rawApi(method: string, pathname: string, opts: Opts<{ data?: string; query?: string[] }>): Promise<void> {
  const ctx = resolveContext(opts);
  const verb = method.toUpperCase();
  if (!/^(GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)$/.test(verb)) {
    throw new CliError(`Unknown HTTP method "${method}".`, { exitCode: EXIT.USAGE, hint: "Usage: generic-translation api <METHOD> <path> [--data <json>]" });
  }
  let body: unknown;
  if (opts.data !== undefined) {
    const text = opts.data.startsWith("@") ? fs.readFileSync(opts.data.slice(1), "utf8") : opts.data === "-" ? fs.readFileSync(0, "utf8") : opts.data;
    try {
      body = JSON.parse(text);
    } catch (err) {
      throw new CliError(`--data is not valid JSON: ${(err as Error).message}`, { exitCode: EXIT.USAGE });
    }
  }
  const query: Record<string, string> = {};
  for (const pair of opts.query ?? []) {
    const eq = pair.indexOf("=");
    if (eq < 1) throw new CliError(`--query expects key=value (got "${pair}")`, { exitCode: EXIT.USAGE });
    query[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  // `:projectId` in the path is shorthand for the current project.
  let resolved = pathname.startsWith("/") ? pathname : `/${pathname}`;
  if (resolved.includes(":projectId")) resolved = resolved.replace(":projectId", encodeURIComponent(requireProject(ctx)));
  const result = await api<unknown>(ctx, resolved, { method: verb, body, query });
  ui.raw(typeof result === "string" ? result : JSON.stringify(result ?? null, null, 2));
}

export function registerManage(program: Command): void {
  common(program.command("configure").alias("config"), { locales: true })
    .description(`view or change ${CONFIG_FILE} (interactive when run without flags)`)
    .option("--show", "print the current config and exit")
    .option("--add-locale <codes>", "add target locales")
    .option("--remove-locale <codes>", "remove target locales")
    .option("--src <globs>", "comma-separated source globs")
    .option("--output <path>", "output path template containing [locale]")
    .option("--dictionary <path>", "dictionary JSON file")
    .option("--publish", "publish to the CDN after `generic-translation translate`")
    .option("--no-publish", "do not publish after `generic-translation translate`")
    .option("--base-url <url>", "API base URL to store in the config")
    .action(configure);

  const keys = program.command("keys").description("manage project API keys");
  common(keys.command("create"))
    .description("create a project API key (shown once)")
    .option("-n, --name <name>", "key name", "CLI key")
    .option("-p, --permissions <list>", "comma-separated permissions (default: the API's defaults)")
    .action(keysCreate);
  common(keys.command("list").alias("ls")).description("list the project's API keys").action(keysList);
  common(keys.command("revoke <keyId>").alias("rm")).description("revoke an API key").action(keysRevoke);

  const projects = program.command("projects").description("list and create projects");
  common(projects.command("list").alias("ls")).description("list projects you can access").option("--org <id>", "only this organization").action(projectsList);
  common(projects.command("create <name>"), { locales: true })
    .description("create a project (needs `generic-translation login`)")
    .option("--org <id>", "organization id or name (default: your first organization)")
    .option("--save", `write the new project id to ${CONFIG_FILE}`)
    .action(projectsCreate);

  common(program.command("locales"))
    .description("list supported locales with their names")
    .option("-s, --search <text>", "filter by code or name")
    .option("--configured", "only the locales in your config")
    .action(locales);

  common(program.command("api <method> <path>"))
    .description("send an authenticated request to the API and print the response")
    .option("-d, --data <json>", "JSON request body (or @file, or - for stdin)")
    .option("-q, --query <key=value>", "query parameter (repeatable)", (value: string, prev: string[] = []) => [...prev, value])
    .addHelpText("after", "\nExamples:\n  generic-translation api GET /v1/me\n  generic-translation api GET /v1/projects/:projectId/stats\n  generic-translation api PUT /v1/projects/:projectId/context --data '{\"instructions\":\"Friendly, concise.\"}'")
    .action(rawApi);
}
