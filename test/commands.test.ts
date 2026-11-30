import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cli, isolateEnv, readJson, specHash, tmpDir, writeFiles } from "./helpers/harness.js";
import { MockGenericTranslation } from "./helpers/mock-server.js";

let mock: MockGenericTranslation;
let root: string;
let configHome: string;
let seed: ReturnType<MockGenericTranslation["seed"]>;
let restoreEnv: () => void;

beforeEach(async () => {
  mock = await new MockGenericTranslation().start();
  seed = mock.seed();
  root = tmpDir();
  configHome = path.join(root, ".config-home");
  restoreEnv = isolateEnv({ GENERIC_TRANSLATION_CONFIG_DIR: configHome, GENERIC_TRANSLATION_API_URL: mock.url });
});

afterEach(async () => {
  restoreEnv();
  await mock.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

const credentialsFile = () => path.join(configHome, "credentials.json");

describe("login / whoami / logout", () => {
  it("logs in with email + password and stores the session with mode 0600", async () => {
    const res = await cli(["login", "--cwd", root, "--email", "dev@example.test", "--password", "hunter22", "--json"]);
    expect(res.code).toBe(0);
    expect(res.json.user.email).toBe("dev@example.test");
    const stored = readJson(credentialsFile());
    expect(stored.token).toMatch(/^gt-sess-/);
    expect(stored.email).toBe("dev@example.test");
    expect(fs.statSync(credentialsFile()).mode & 0o777).toBe(0o600);

    const who = await cli(["whoami", "--cwd", root, "--json"]);
    expect(who.code).toBe(0);
    expect(who.json).toMatchObject({ kind: "session", source: "session", user: { email: "dev@example.test" } });
    expect(who.json.orgs[0].id).toBe(seed.orgId);

    const out = await cli(["logout", "--cwd", root]);
    expect(out.code).toBe(0);
    expect(fs.existsSync(credentialsFile())).toBe(false);
    expect(mock.requests.some((r) => r.path === "/v1/auth/logout" && r.token === stored.token)).toBe(true);
    expect((await cli(["whoami", "--cwd", root])).code).toBe(3);
  });

  it("rejects a wrong password with exit code 3", async () => {
    const res = await cli(["login", "--cwd", root, "--email", "dev@example.test", "--password", "nope"]);
    expect(res.code).toBe(3);
    expect(res.stderr).toContain("Invalid email or password");
    expect(fs.existsSync(credentialsFile())).toBe(false);
  });

  it("stores an existing token with --token after checking it", async () => {
    const res = await cli(["login", "--cwd", root, "--token", seed.session]);
    expect(res.code).toBe(0);
    expect(readJson(credentialsFile()).token).toBe(seed.session);
    expect((await cli(["login", "--cwd", root, "--token", "gt-sess-bogus"])).code).toBe(3);
  });

  it("can sign up", async () => {
    const res = await cli(["login", "--cwd", root, "--signup", "--email", "new@example.test", "--password", "longpassword", "--name", "New", "--json"]);
    expect(res.code).toBe(0);
    expect(res.json.user.name).toBe("New");
  });

  it("describes a project API key in whoami", async () => {
    const res = await cli(["whoami", "--cwd", root, "--api-key", seed.apiKey, "--json"]);
    expect(res.code).toBe(0);
    expect(res.json).toMatchObject({ kind: "api-key", source: "flag", project: { id: seed.projectId } });
  });

  it("fails without a TTY when the password is not given", async () => {
    const res = await cli(["login", "--cwd", root, "--email", "dev@example.test"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("non-interactive");
  });
});

describe("init", () => {
  it("--yes writes a config for the detected framework without credentials", async () => {
    writeFiles(root, { "package.json": { name: "my-app", dependencies: { react: "19" }, devDependencies: { vite: "6" } }, "src/main.tsx": "" });
    const res = await cli(["init", "--cwd", root, "--yes", "--locales", "es,ja", "--json"]);
    expect(res.code).toBe(0);
    expect(res.json.framework).toBe("vite");
    expect(readJson(path.join(root, "generic-translation.config.json"))).toEqual({
      defaultLocale: "en",
      locales: ["es", "ja"],
      src: ["src/**/*.{ts,tsx,js,jsx}"],
      output: "public/_generic-translation/[locale].json",
      publish: false,
    });
    expect(fs.existsSync(path.join(root, ".env.local"))).toBe(false);
    expect(res.json.nextSteps.join("\n")).toContain("generic-translation login");
    expect(res.json.nextSteps.join("\n")).toContain("npm install -D @generic-translation/cli");
    expect(res.json.notice).toContain("https://github.com/generic-translation/generic-translation");
  });

  it("prints the not-on-npm notice after the next steps", async () => {
    writeFiles(root, { "package.json": { name: "srv", dependencies: { express: "5" } }, "server/index.ts": "" });
    const res = await cli(["init", "--cwd", root, "--yes"]);
    expect(res.code).toBe(0);
    expect(res.stdout + res.stderr).toContain("not on npm yet");
    expect(readJson(path.join(root, "generic-translation.config.json")).src).toEqual(["server/**/*.{ts,tsx,js,jsx}"]);
  });

  it("creates the project and a key through the session, writing .env.local and .gitignore", async () => {
    fs.mkdirSync(configHome, { recursive: true });
    fs.writeFileSync(credentialsFile(), JSON.stringify({ token: seed.session }));
    writeFiles(root, { "package.json": { name: "@acme/shop", dependencies: { next: "15", react: "19" } }, "app/page.tsx": "", ".gitignore": "node_modules\n" });
    const res = await cli(["init", "--cwd", root, "--yes", "--create-project", "--locales", "fr", "--json"]);
    expect(res.stderr).not.toContain("✖");
    expect(res.code).toBe(0);
    expect(res.json.framework).toBe("next-app");
    const project = res.json.createdProject;
    expect(project).toMatchObject({ name: "shop", orgId: seed.orgId, defaultLocale: "en", locales: ["fr"] });
    const config = readJson(path.join(root, "generic-translation.config.json"));
    expect(config.projectId).toBe(project.id);
    const env = fs.readFileSync(path.join(root, ".env.local"), "utf8");
    expect(env).toContain(`GENERIC_TRANSLATION_PROJECT_ID=${project.id}`);
    expect(env).toMatch(/GENERIC_TRANSLATION_API_KEY=gt-api-/);
    expect(fs.readFileSync(path.join(root, ".gitignore"), "utf8")).toContain(".env.local");

    // the written key works for translate straight away
    writeFiles(root, { "app/page.tsx": `import { T } from "@generic-translation/react";\nexport default () => <T>Hi</T>;\n` });
    fs.rmSync(credentialsFile());
    const translated = await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(translated.code).toBe(0);
    expect(readJson(path.join(root, "public/_generic-translation/fr.json"))).toEqual({ [specHash("Hi")]: "[fr] Hi" });
  });

  it("refuses to overwrite an existing config without --force", async () => {
    writeFiles(root, { "generic-translation.config.json": { locales: ["es"] } });
    const res = await cli(["init", "--cwd", root, "--yes"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("--force");
    expect((await cli(["init", "--cwd", root, "--yes", "--force", "--framework", "node"])).code).toBe(0);
    expect(readJson(path.join(root, "generic-translation.config.json")).output).toBe("locales/[locale].json");
  });

  it("--create-project without a session is an auth error", async () => {
    const res = await cli(["init", "--cwd", root, "--yes", "--create-project", "x"]);
    expect(res.code).toBe(3);
  });
});

describe("projects / keys / api", () => {
  beforeEach(() => {
    fs.mkdirSync(configHome, { recursive: true });
    fs.writeFileSync(credentialsFile(), JSON.stringify({ token: seed.session }));
  });

  it("lists and creates projects, optionally saving the id", async () => {
    const list = await cli(["projects", "list", "--cwd", root, "--json"]);
    expect(list.code).toBe(0);
    expect(list.json.map((p: any) => p.id)).toEqual([seed.projectId]);

    const created = await cli(["projects", "create", "Marketing", "--cwd", root, "--locales", "de", "--save", "--json"]);
    expect(created.code).toBe(0);
    expect(created.json).toMatchObject({ name: "Marketing", locales: ["de"] });
    expect(readJson(path.join(root, "generic-translation.config.json")).projectId).toBe(created.json.id);
  });

  it("creates, lists and revokes keys", async () => {
    const created = await cli(["keys", "create", "--cwd", root, "--project-id", seed.projectId, "--name", "ci", "--permissions", "translations:enqueue,files:write", "--json"]);
    expect(created.code).toBe(0);
    expect(created.json.key).toMatch(/^gt-api-/);
    expect(created.json.permissions).toEqual(["translations:enqueue", "files:write"]);

    const list = await cli(["keys", "list", "--cwd", root, "--project-id", seed.projectId, "--json"]);
    expect(list.json.map((k: any) => k.name)).toContain("ci");
    expect(list.json.every((k: any) => k.key === undefined)).toBe(true);

    expect((await cli(["keys", "revoke", created.json.id, "--cwd", root, "--project-id", seed.projectId])).code).toBe(0);
    expect((await cli(["keys", "revoke", created.json.id, "--cwd", root, "--project-id", seed.projectId])).code).toBe(4);
  });

  it("sends raw requests with `generic-translation api`, expanding :projectId", async () => {
    const me = await cli(["api", "GET", "/v1/me", "--cwd", root]);
    expect(me.code).toBe(0);
    expect(JSON.parse(me.stdout).user.email).toBe("dev@example.test");

    const created = await cli(["api", "post", `/v1/orgs/${seed.orgId}/projects`, "--cwd", root, "--data", '{"name":"Raw"}']);
    expect(JSON.parse(created.stdout).name).toBe("Raw");

    const project = await cli(["api", "GET", "/v1/projects/:projectId", "--cwd", root, "--project-id", seed.projectId]);
    expect(JSON.parse(project.stdout).id).toBe(seed.projectId);

    expect((await cli(["api", "GET", "/v1/me", "--cwd", root, "--data", "{bad"])).code).toBe(2);
    expect((await cli(["api", "FETCH", "/v1/me", "--cwd", root])).code).toBe(2);
    const missing = await cli(["api", "GET", "/v1/nope", "--cwd", root]);
    expect(missing.code).toBe(4);
    expect(missing.stderr).toContain("API error 404 (not_found)");
  });
});

describe("extract / validate / configure", () => {
  const app = `import { T, Var } from "@generic-translation/react";
import { getGenericTranslation } from "@generic-translation/react/server";
export default async function Page({ user }: { user: string }) {
  const t = await getGenericTranslation();
  return <><T id="home.title">Welcome <Var>{user}</Var></T><p>{t("Footer text", { $context: "footer" })}</p></>;
}
`;

  beforeEach(() => {
    writeFiles(root, {
      "generic-translation.config.json": { locales: ["es"], src: ["app/**/*.tsx"], dictionary: "dictionary.json" },
      "app/page.tsx": app,
      "dictionary.json": { nav: { home: "Home", about: ["About us", { context: "menu" }] } },
    });
  });

  it("writes the source map for the default locale (alias `generate`)", async () => {
    const res = await cli(["generate", "--cwd", root, "--json"]);
    expect(res.code).toBe(0);
    const expected = {
      [specHash("Welcome {v0}")]: "Welcome {v0}",
      [specHash("Footer text", "footer")]: "Footer text",
      [specHash("Home")]: "Home",
      [specHash("About us", "menu")]: "About us",
    };
    expect(readJson(path.join(root, "public/_generic-translation/en.json"))).toEqual(expected);
    expect(res.json.count).toBe(4);
    expect(res.json.entries.find((e: any) => e.source === "Home").id).toBe("nav.home");
    expect(mock.requests).toHaveLength(0);
  });

  it("supports --out and --dry-run", async () => {
    expect((await cli(["extract", "--cwd", root, "--dry-run"])).code).toBe(0);
    expect(fs.existsSync(path.join(root, "public"))).toBe(false);
    expect((await cli(["extract", "--cwd", root, "--out", "messages.json"])).code).toBe(0);
    expect(Object.keys(readJson(path.join(root, "messages.json")))).toHaveLength(4);
  });

  it("validate passes on clean sources and fails on broken ones", async () => {
    const ok = await cli(["validate", "--cwd", root, "--json"]);
    expect(ok.code).toBe(0);
    expect(ok.json).toMatchObject({ ok: true, errors: 0, messages: 4 });

    writeFiles(root, { "app/bad.tsx": `import { useGenericTranslation } from "@generic-translation/react";\nexport function B({ k }: { k: string }) {\n  const t = useGenericTranslation();\n  return t(k) + t("Broken {name");\n}\n` });
    const bad = await cli(["validate", "--cwd", root, "--json"]);
    expect(bad.code).toBe(1);
    expect(bad.json.ok).toBe(false);
    const codes = bad.json.diagnostics.map((d: any) => [d.code, `${d.file}:${d.line}:${d.column}`]);
    expect(codes).toEqual([
      ["dynamic_t_argument", "app/bad.tsx:4:12"],
      ["invalid_icu", "app/bad.tsx:4:19"],
    ]);
  });

  it("validate checks existing locale files for ICU validity and compatibility", async () => {
    writeFiles(root, {
      "public/_generic-translation/es.json": {
        [specHash("Welcome {v0}")]: "Bienvenido {usuario}",
        [specHash("Footer text", "footer")]: "Pie {roto",
        [specHash("Home")]: "Inicio",
        deadbeefdeadbeefdeadbeefdeadbeef: "viejo",
      },
    });
    const res = await cli(["validate", "--cwd", root, "--json"]);
    expect(res.code).toBe(1);
    const codes = res.json.diagnostics.map((d: any) => d.code).sort();
    expect(codes).toEqual(["incompatible_translation", "invalid_translation", "unknown_hash"]);
    expect(res.json.coverage).toEqual([{ locale: "es", file: "public/_generic-translation/es.json", exists: true, translated: 3, missing: 1 }]);
    // --strict also fails on untranslated messages
    writeFiles(root, {
      "public/_generic-translation/es.json": { [specHash("Home")]: "Inicio" },
    });
    expect((await cli(["validate", "--cwd", root])).code).toBe(0);
    expect((await cli(["validate", "--cwd", root, "--strict"])).code).toBe(1);
  });

  it("configure updates fields headlessly and validates them", async () => {
    const res = await cli(["configure", "--cwd", root, "--add-locale", "fr,ja", "--remove-locale", "es", "--publish", "--project-id", "prj_x"]);
    expect(res.code).toBe(0);
    const config = readJson(path.join(root, "generic-translation.config.json"));
    expect(config).toMatchObject({ projectId: "prj_x", locales: ["fr", "ja"], publish: true });
    expect((await cli(["configure", "--cwd", root, "--output", "no-placeholder.json"])).code).toBe(2);
    const shown = await cli(["configure", "--cwd", root, "--show", "--json"]);
    expect(shown.json.resolved.locales).toEqual(["fr", "ja"]);
  });

  it("configure without a config file is a usage error", async () => {
    fs.rmSync(path.join(root, "generic-translation.config.json"));
    const res = await cli(["configure", "--cwd", root, "--add-locale", "fr"]);
    expect(res.code).toBe(2);
    expect(res.stderr).toContain("generic-translation init");
  });
});
