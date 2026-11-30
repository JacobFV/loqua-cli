import fs from "node:fs";
import path from "node:path";
import type { Command } from "commander";
import { getLocaleName } from "@generic-translation/core";
import { CONFIG_FILE, normalizeConfig, parseLocaleList, writeConfig, type RawConfig } from "../config.js";
import { api, resolveContext, type Context } from "../context.js";
import { ensureGitignored, upsertEnvFile } from "../env.js";
import { CliError, EXIT } from "../errors.js";
import { PREPUBLISH_NOTICE } from "../notice.js";
import { describeFramework, detectFramework, FRAMEWORKS, type Framework } from "../framework.js";
import { ask, canPrompt, confirm, select } from "../prompt.js";
import { c, ui } from "../ui.js";
import { asList, common, splitList, unwrapRecord, type Opts } from "./shared.js";

interface InitFlags {
  yes?: boolean;
  force?: boolean;
  framework?: string;
  src?: string;
  output?: string;
  dictionary?: string;
  createProject?: string | boolean;
  org?: string;
  env?: boolean;
  publish?: boolean;
}

interface Org {
  id: string;
  name: string;
  role?: string;
}
interface Project {
  id: string;
  name: string;
  orgId?: string;
}

const DEFAULT_TARGETS = ["es", "fr"];

async function pickOrg(ctx: Context, flag: string | undefined, interactive: boolean): Promise<Org> {
  const me = await api<{ orgs?: Org[] }>(ctx, "/v1/me");
  const orgs = asList<Org>(me.orgs);
  if (orgs.length === 0) throw new CliError("Your account does not belong to any organization.", { exitCode: EXIT.FAILURE });
  if (flag) {
    const match = orgs.find((o) => o.id === flag || o.name === flag);
    if (!match) throw new CliError(`Organization "${flag}" not found. Available: ${orgs.map((o) => `${o.name} (${o.id})`).join(", ")}`, { exitCode: EXIT.USAGE });
    return match;
  }
  if (orgs.length === 1 || !interactive) return orgs[0]!;
  return select(
    "Which organization should own the project?",
    orgs.map((o) => ({ label: `${o.name} ${c.dim(o.id)}`, value: o })),
  );
}

export async function init(opts: Opts<InitFlags>): Promise<void> {
  const ctx = resolveContext({ ...opts, locales: undefined, defaultLocale: undefined });
  const root = opts.config ? path.dirname(path.resolve(ctx.cwd, opts.config)) : ctx.cwd;
  const configPath = opts.config ? path.resolve(ctx.cwd, opts.config) : path.join(root, CONFIG_FILE);
  const interactive = !opts.yes && canPrompt() && !opts.json;

  if (fs.existsSync(configPath) && !opts.force) {
    if (!interactive || !(await confirm(`${path.basename(configPath)} already exists. Overwrite it?`, false))) {
      throw new CliError(`${configPath} already exists.`, {
        exitCode: EXIT.USAGE,
        code: "config_exists",
        hint: "Pass --force to overwrite it, or use `generic-translation configure` to change individual settings.",
      });
    }
  }

  // 1. framework
  let framework: Framework;
  if (opts.framework) {
    if (!FRAMEWORKS.includes(opts.framework as Framework)) {
      throw new CliError(`Unknown framework "${opts.framework}". Use one of: ${FRAMEWORKS.join(", ")}`, { exitCode: EXIT.USAGE });
    }
    framework = opts.framework as Framework;
  } else {
    framework = detectFramework(root);
    if (interactive) {
      const detected = describeFramework(framework, root);
      if (!(await confirm(`Detected ${c.bold(detected.label)}. Is that right?`, true))) {
        framework = await select(
          "Which setup are you using?",
          FRAMEWORKS.map((id) => ({ label: describeFramework(id, root).label, value: id })),
        );
      }
    }
  }
  const info = describeFramework(framework, root);
  ui.info(`Framework: ${c.bold(info.label)}`);

  // 2. locales
  let defaultLocale = opts.defaultLocale ? parseLocaleList(opts.defaultLocale)![0]! : "en";
  let locales = parseLocaleList(opts.locales);
  if (interactive) {
    if (!opts.defaultLocale) defaultLocale = parseLocaleList(await ask("Source locale of your app?", { default: defaultLocale }))![0] ?? defaultLocale;
    while (!locales) {
      const answer = await ask("Target locales (comma separated)?", { default: DEFAULT_TARGETS.join(", ") });
      try {
        locales = parseLocaleList(answer);
      } catch (err) {
        ui.warn((err as Error).message);
      }
    }
  }
  locales = (locales ?? DEFAULT_TARGETS).filter((l) => l !== defaultLocale);

  // 3. project + key
  let projectId = opts.projectId || ctx.env.GENERIC_TRANSLATION_PROJECT_ID || ctx.loaded.raw.projectId;
  let apiKey = opts.apiKey ?? (ctx.auth?.source === "env" && ctx.auth.kind === "api-key" ? ctx.auth.token : undefined);
  let createdProject: Project | undefined;
  const hasSession = ctx.auth?.kind === "session";

  let wantsProject = Boolean(opts.createProject);
  if (!projectId && !wantsProject && hasSession && interactive) {
    wantsProject = await confirm("Create a Generic Translation project for this app now?", true);
  }
  if (wantsProject) {
    if (!hasSession) {
      throw new CliError("Creating a project needs a user session.", { exitCode: EXIT.AUTH, hint: "Run `generic-translation login` first, or pass an existing --project-id." });
    }
    let name = typeof opts.createProject === "string" ? opts.createProject : "";
    if (!name) {
      const fallback = readPackageName(root) ?? path.basename(root);
      name = interactive ? await ask("Project name?", { default: fallback }) : fallback;
    }
    const org = await pickOrg(ctx, opts.org, interactive);
    createdProject = unwrapRecord<Project>(
      await api(ctx, `/v1/orgs/${encodeURIComponent(org.id)}/projects`, { method: "POST", body: { name, defaultLocale, locales } }),
      "project",
    );
    projectId = createdProject.id;
    ui.success(`Created project ${c.bold(createdProject.name)} ${c.dim(`(${projectId})`)} in ${org.name}`);
  }

  // A project key lets builds and CI translate without a user session.
  if (projectId && !apiKey && hasSession && opts.env !== false) {
    try {
      const res = await api<{ key?: string }>(ctx, `/v1/projects/${encodeURIComponent(projectId)}/keys`, {
        method: "POST",
        body: { name: `CLI (${path.basename(root)})` },
      });
      if (res.key) {
        apiKey = res.key;
        ui.success("Created a project API key");
      }
    } catch (err) {
      ui.warn(`Could not create an API key automatically: ${(err as Error).message}`);
    }
  }

  // 4. config file
  const raw: RawConfig = {
    ...(projectId && projectId !== "current" ? { projectId } : {}),
    ...(opts.apiUrl ? { baseUrl: opts.apiUrl.replace(/\/+$/, "") } : {}),
    defaultLocale,
    locales,
    src: splitList(opts.src) ?? info.src,
    ...(opts.dictionary ? { dictionary: opts.dictionary } : fs.existsSync(path.join(root, "dictionary.json")) ? { dictionary: "dictionary.json" } : {}),
    output: opts.output ?? info.output,
    publish: Boolean(opts.publish),
  };
  normalizeConfig(raw, configPath);
  writeConfig(configPath, raw);
  ui.success(`Wrote ${c.bold(path.relative(ctx.cwd, configPath) || CONFIG_FILE)}`);

  // 5. credentials
  let envFile: string | undefined;
  if (opts.env !== false && (apiKey || projectId)) {
    envFile = path.join(root, ".env.local");
    const values: Record<string, string> = {};
    if (projectId && projectId !== "current") values.GENERIC_TRANSLATION_PROJECT_ID = projectId;
    if (apiKey) values.GENERIC_TRANSLATION_API_KEY = apiKey;
    upsertEnvFile(envFile, values);
    const ignored = ensureGitignored(root, ".env.local");
    ui.success(`Saved ${Object.keys(values).join(" and ")} to ${c.bold(".env.local")}${ignored ? " (added to .gitignore)" : ""}`);
  }

  // 6. next steps
  ui.log();
  ui.heading("Next steps");
  const steps = [...info.nextSteps];
  if (!projectId) steps.unshift("Run `generic-translation login`, then `generic-translation projects create <name> --save` (or copy a project id and API key from the dashboard into .env.local).");
  else if (!apiKey && !hasSession) steps.unshift("Add GENERIC_TRANSLATION_API_KEY to .env.local (create one with `generic-translation keys create` after `generic-translation login`).");
  steps.forEach((step, i) => ui.log(`  ${c.dim(`${i + 1}.`)} ${step}`));
  if (PREPUBLISH_NOTICE) ui.warn(PREPUBLISH_NOTICE);
  ui.log();
  ui.dim(`Translating ${defaultLocale} (${getLocaleName(defaultLocale)}) into ${locales.map((l) => `${l} (${getLocaleName(l)})`).join(", ") || "no locales yet"}.`);

  ui.json({
    configPath,
    framework,
    config: raw,
    projectId: projectId ?? null,
    createdProject: createdProject ?? null,
    envFile: envFile ?? null,
    apiKeyWritten: Boolean(apiKey && envFile),
    nextSteps: steps,
    notice: PREPUBLISH_NOTICE,
  });
}

function readPackageName(root: string): string | undefined {
  try {
    const name = (JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as { name?: string }).name;
    return name?.replace(/^@[^/]+\//, "") || undefined;
  } catch {
    return undefined;
  }
}

export function registerInit(program: Command): void {
  common(program.command("init"), { locales: true })
    .description("set up Generic Translation in this project: config file, project, and credentials")
    .option("-y, --yes", "accept detected defaults without prompting (headless)")
    .option("--force", `overwrite an existing ${CONFIG_FILE}`)
    .option("--framework <id>", `skip detection (${FRAMEWORKS.join(" | ")})`)
    .option("--src <globs>", "comma-separated source globs")
    .option("--output <path>", 'output template, e.g. "public/_generic-translation/[locale].json"')
    .option("--dictionary <path>", "dictionary JSON file")
    .option("--create-project [name]", "create a project through the API (needs `generic-translation login`)")
    .option("--org <id>", "organization for --create-project")
    .option("--publish", "set `publish: true` so `generic-translation translate` also publishes to the CDN")
    .option("--no-env", "do not write .env.local")
    .action(init);
}
