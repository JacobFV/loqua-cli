import type { Command } from "commander";
import { api, requireAuth, resolveContext } from "../context.js";
import { clearCredentials, credentialsPath, readCredentials, writeCredentials } from "../credentials.js";
import { CliError, EXIT } from "../errors.js";
import { apiRequest } from "../http.js";
import { ask, askSecret } from "../prompt.js";
import { c, ui } from "../ui.js";
import { asList, common, type Opts } from "./shared.js";

interface User {
  id: string;
  email: string;
  name?: string;
}
interface OrgWithRole {
  id: string;
  name: string;
  role?: string;
}
interface Me {
  user: User;
  orgs?: OrgWithRole[];
}

export async function login(opts: Opts<{ token?: string; email?: string; password?: string; signup?: boolean; name?: string }>): Promise<void> {
  const ctx = resolveContext(opts);
  let token = opts.token;
  let user: User | undefined;

  if (token) {
    const me = await apiRequest<Me>("/v1/me", { baseUrl: ctx.baseUrl, token });
    user = me.user;
  } else {
    const email = opts.email || ctx.env.GENERIC_TRANSLATION_EMAIL || (await ask("Email:", { what: "your email (use --email)" }));
    const password = opts.password || ctx.env.GENERIC_TRANSLATION_PASSWORD || (await askSecret("Password:"));
    if (!email || !password) throw new CliError("Email and password are required.", { exitCode: EXIT.USAGE });
    const body = opts.signup ? { email, password, name: opts.name || email.split("@")[0] } : { email, password };
    const res = await apiRequest<{ token: string; user: User }>(opts.signup ? "/v1/auth/signup" : "/v1/auth/login", {
      baseUrl: ctx.baseUrl,
      method: "POST",
      body,
    });
    token = res.token;
    user = res.user;
  }

  const file = writeCredentials({ token, baseUrl: ctx.baseUrl, email: user?.email, userId: user?.id }, ctx.env);
  ui.success(`Logged in${user?.email ? ` as ${c.bold(user.email)}` : ""}.`);
  ui.dim(`Session saved to ${file}`);
  ui.json({ ok: true, user: user ?? null, credentialsPath: file });
}

export async function logout(opts: Opts): Promise<void> {
  const ctx = resolveContext(opts);
  const stored = readCredentials(ctx.env);
  if (stored) {
    try {
      await apiRequest("/v1/auth/logout", { baseUrl: stored.baseUrl ?? ctx.baseUrl, token: stored.token, method: "POST" });
    } catch {
      /* the local session is removed regardless */
    }
  }
  const removed = clearCredentials(ctx.env);
  if (removed) ui.success("Logged out.");
  else ui.info("No stored session.");
  ui.json({ ok: true, removed });
}

export async function whoami(opts: Opts): Promise<void> {
  const ctx = resolveContext(opts);
  const auth = requireAuth(ctx);
  const sourceLabel = { flag: "--api-key flag", env: "GENERIC_TRANSLATION_API_KEY", session: `stored session (${credentialsPath(ctx.env)})` }[auth.source];

  if (auth.kind === "session") {
    const me = await api<Me>(ctx, "/v1/me");
    const orgs = asList<OrgWithRole>(me.orgs);
    ui.log(`${c.bold(me.user.email)}${me.user.name ? ` (${me.user.name})` : ""}`);
    ui.dim(`auth: ${sourceLabel}`);
    ui.dim(`api:  ${ctx.baseUrl}`);
    if (orgs.length > 0) {
      ui.log();
      ui.table(
        orgs.map((o) => [o.id, o.name, o.role ?? ""]),
        { head: ["ORG", "NAME", "ROLE"] },
      );
    }
    ui.json({ kind: "session", source: auth.source, baseUrl: ctx.baseUrl, user: me.user, orgs });
    return;
  }

  const project = await api<{ id: string; name: string; defaultLocale?: string; locales?: string[] }>(ctx, `/v1/projects/${encodeURIComponent(ctx.projectId ?? "current")}`);
  ui.log(`Project API key for ${c.bold(project.name)} ${c.dim(`(${project.id})`)}`);
  ui.dim(`auth: ${sourceLabel}`);
  ui.dim(`api:  ${ctx.baseUrl}`);
  ui.json({ kind: "api-key", source: auth.source, baseUrl: ctx.baseUrl, project });
}

export function registerAuth(program: Command): void {
  common(program.command("login"))
    .description("log in with email and password (or --token) and store the session")
    .option("--email <email>", "account email (or GENERIC_TRANSLATION_EMAIL)")
    .option("--password <password>", "account password (or GENERIC_TRANSLATION_PASSWORD); prompted when omitted")
    .option("--token <token>", "store an existing session token instead of logging in")
    .option("--signup", "create a new account instead of logging in")
    .option("--name <name>", "display name for --signup")
    .action(login);

  common(program.command("logout")).description("end the stored session").action(logout);

  common(program.command("whoami")).description("show which credentials are in use and who they belong to").action(whoami);
}
