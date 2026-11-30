import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cli, isolateEnv, readJson, specHash, tmpDir, writeFiles } from "./helpers/harness.js";
import { MockGenericTranslation } from "./helpers/mock-server.js";

const APP = `import { T, Var, Plural, useGenericTranslation } from "@generic-translation/react";

export function App({ name, count }: { name: string; count: number }) {
  const t = useGenericTranslation();
  return (
    <main>
      <T>Hello <b>{"world"}</b>!</T>
      <T context="greeting">Welcome, <Var name="name">{name}</Var>.</T>
      <T>
        <Plural n={count} one="One file" other="Many files" />
      </T>
      <button title={t("Save changes")}>{t("Hi {name}", { name })}</button>
    </main>
  );
}
`;

const MESSAGES = [
  ["Hello <0>world</0>!", ""],
  ["Welcome, {name}.", "greeting"],
  ["{n, plural, one {One file} other {Many files}}", ""],
  ["Save changes", ""],
  ["Hi {name}", ""],
] as const;

let mock: MockGenericTranslation;
let root: string;
let seed: ReturnType<MockGenericTranslation["seed"]>;
let restoreEnv: () => void;

function entryRequests() {
  return mock.requests.filter((r) => r.method === "POST" && r.path.endsWith("/entries"));
}

beforeEach(async () => {
  mock = await new MockGenericTranslation().start();
  seed = mock.seed({ locales: ["es", "fr"] });
  root = tmpDir();
  restoreEnv = isolateEnv({ GENERIC_TRANSLATION_CONFIG_DIR: path.join(root, ".config-home") });
  writeFiles(root, {
    "generic-translation.config.json": { projectId: seed.projectId, baseUrl: mock.url, defaultLocale: "en", locales: ["es", "fr"], src: ["src/**/*.{ts,tsx}"] },
    "src/App.tsx": APP,
    ".env.local": `GENERIC_TRANSLATION_API_KEY=${seed.apiKey}\n`,
  });
});

afterEach(async () => {
  restoreEnv();
  await mock.stop();
  fs.rmSync(root, { recursive: true, force: true });
});

describe("generic-translation translate (against the mock API)", () => {
  it("extracts, submits, waits, downloads and writes every locale file", async () => {
    const res = await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(res.stderr).not.toContain("✖");
    expect(res.code).toBe(0);

    // source map for the default locale
    const en = readJson(path.join(root, "public/_generic-translation/en.json"));
    const expected = Object.fromEntries(MESSAGES.map(([m, ctx]) => [specHash(m, ctx), m]));
    expect(en).toEqual(expected);

    for (const locale of ["es", "fr"]) {
      const map = readJson(path.join(root, `public/_generic-translation/${locale}.json`));
      expect(Object.keys(map).sort()).toEqual(Object.keys(expected).sort());
      for (const [hash, source] of Object.entries(expected)) expect(map[hash]).toBe(`[${locale}] ${source}`);
      // keys are written sorted, so diffs stay stable
      expect(Object.keys(map)).toEqual(Object.keys(map).sort());
    }

    const [submit] = entryRequests();
    expect(submit!.token).toBe(seed.apiKey);
    expect(submit!.path).toBe(`/v1/projects/${seed.projectId}/entries`);
    expect(submit!.body.locales).toEqual(["es", "fr"]);
    expect(submit!.body.branch).toBe("main");
    expect(submit!.body.entries).toHaveLength(5);
    expect(submit!.body.entries.find((e: any) => e.source === "Welcome, {name}.")).toMatchObject({ context: "greeting", dataFormat: "ICU", hash: specHash("Welcome, {name}.", "greeting") });

    const lock = readJson(path.join(root, "generic-translation.lock.json"));
    expect(lock.projectId).toBe(seed.projectId);
    expect(Object.keys(lock.entries)).toHaveLength(5);
    for (const entry of Object.values<any>(lock.entries)) expect(entry.locales).toEqual(["es", "fr"]);
  });

  it("uses the lock file so a repeat run sends nothing, and a change sends only the new message", async () => {
    expect((await cli(["translate", "--cwd", root, "--branch", "main"])).code).toBe(0);
    expect(entryRequests()).toHaveLength(1);

    const again = await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(again.code).toBe(0);
    expect(entryRequests()).toHaveLength(1);
    expect(again.stdout).toContain("nothing new to submit");

    fs.writeFileSync(path.join(root, "src/App.tsx"), APP.replace("Save changes", "Save all changes"));
    expect((await cli(["translate", "--cwd", root, "--branch", "main"])).code).toBe(0);
    const third = entryRequests()[1]!;
    expect(third.body.entries.map((e: any) => e.source)).toEqual(["Save all changes"]);

    const lock = readJson(path.join(root, "generic-translation.lock.json"));
    expect(Object.values<any>(lock.entries).map((e) => e.source)).not.toContain("Save changes");
    const es = readJson(path.join(root, "public/_generic-translation/es.json"));
    expect(Object.values(es)).toContain("[es] Save all changes");
    expect(Object.values(es)).not.toContain("[es] Save changes");
  });

  it("--force ignores the lock and asks the API to re-translate", async () => {
    await cli(["translate", "--cwd", root, "--branch", "main"]);
    const res = await cli(["translate", "--cwd", root, "--branch", "main", "--force"]);
    expect(res.code).toBe(0);
    const second = entryRequests()[1]!;
    expect(second.body.force).toBe(true);
    expect(second.body.entries).toHaveLength(5);
  });

  it("only asks for newly added locales", async () => {
    await cli(["translate", "--cwd", root, "--branch", "main"]);
    const res = await cli(["translate", "--cwd", root, "--branch", "main", "--locales", "es,fr,ja"]);
    expect(res.code).toBe(0);
    expect(entryRequests()[1]!.body.entries).toHaveLength(5);
    expect(readJson(path.join(root, "public/_generic-translation/ja.json"))[specHash("Save changes")]).toBe("[ja] Save changes");
  });

  it("re-submits when the server lacks strings the lock thinks are done (e.g. a new branch)", async () => {
    await cli(["translate", "--cwd", root, "--branch", "main"]);
    const res = await cli(["translate", "--cwd", root, "--branch", "feature-x"]);
    expect(res.code).toBe(0);
    const second = entryRequests()[1]!;
    expect(second.body.branch).toBe("feature-x");
    expect(second.body.entries).toHaveLength(5);
  });

  it("splits more than 2000 messages into several calls", async () => {
    const lines = Array.from({ length: 2101 }, (_, i) => `  t("Message number ${i}");`).join("\n");
    writeFiles(root, { "src/many.ts": `import { useGenericTranslation } from "@generic-translation/react";\nexport function useMany() {\n  const t = useGenericTranslation();\n${lines}\n}\n` });
    const res = await cli(["translate", "--cwd", root, "--branch", "main", "--json"]);
    expect(res.code).toBe(0);
    const sizes = entryRequests().map((r) => r.body.entries.length);
    expect(sizes).toEqual([2000, 106]);
    expect(res.json.jobIds).toHaveLength(2);
    expect(Object.keys(readJson(path.join(root, "public/_generic-translation/fr.json")))).toHaveLength(2106);
  });

  it("prints a single JSON document with --json", async () => {
    const res = await cli(["translate", "--cwd", root, "--branch", "main", "--json"]);
    expect(res.code).toBe(0);
    expect(res.json).toMatchObject({
      projectId: seed.projectId,
      branch: "main",
      locales: ["es", "fr"],
      submitted: 5,
      source: { locale: "en", file: "public/_generic-translation/en.json", messages: 5 },
      published: null,
    });
    expect(res.json.outputs.map((o: any) => o.file)).toEqual(["public/_generic-translation/es.json", "public/_generic-translation/fr.json"]);
  });

  it("--dry-run touches nothing and calls no API", async () => {
    const res = await cli(["translate", "--cwd", root, "--dry-run", "--json"]);
    expect(res.code).toBe(0);
    expect(res.json.dryRun).toBe(true);
    expect(res.json.messages.pending).toBe(5);
    expect(mock.requests).toHaveLength(0);
    expect(fs.existsSync(path.join(root, "public"))).toBe(false);
    expect(fs.existsSync(path.join(root, "generic-translation.lock.json"))).toBe(false);
  });

  it("publishes with --publish or `publish: true` in the config", async () => {
    expect((await cli(["translate", "--cwd", root, "--branch", "main", "--publish"])).code).toBe(0);
    expect(mock.published).toEqual([{ projectId: seed.projectId, locales: ["es", "fr"] }]);

    const config = readJson(path.join(root, "generic-translation.config.json"));
    fs.writeFileSync(path.join(root, "generic-translation.config.json"), JSON.stringify({ ...config, publish: true }));
    expect((await cli(["translate", "--cwd", root, "--branch", "main"])).code).toBe(0);
    expect(mock.published).toHaveLength(2);
    expect((await cli(["translate", "--cwd", root, "--branch", "main", "--no-publish"])).code).toBe(0);
    expect(mock.published).toHaveLength(2);
  });

  it("translates `files` globs, mapping [locale] to each target", async () => {
    writeFiles(root, {
      "locales/en/common.json": { title: "Dashboard", nested: { cta: "Start now" } },
      "docs/en/guide/intro.md": "# Intro\n\nWelcome to the guide.\n",
    });
    const config = readJson(path.join(root, "generic-translation.config.json"));
    fs.writeFileSync(
      path.join(root, "generic-translation.config.json"),
      JSON.stringify({ ...config, files: { json: { include: ["locales/[locale]/*.json"] }, md: { include: ["docs/[locale]/**/*.md"] } } }),
    );
    const res = await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(res.stderr).not.toContain("✖");
    expect(res.code).toBe(0);
    expect(readJson(path.join(root, "locales/fr/common.json"))).toEqual({ title: "[fr] Dashboard", nested: { cta: "[fr] Start now" } });
    expect(fs.readFileSync(path.join(root, "docs/es/guide/intro.md"), "utf8")).toBe("[es] # Intro\n\n[es] Welcome to the guide.\n");

    const uploads = mock.requests.filter((r) => r.method === "POST" && r.path.endsWith("/files"));
    expect(uploads.map((u) => [u.body.fileName, u.body.fileFormat])).toEqual([
      ["locales/en/common.json", "json"],
      ["docs/en/guide/intro.md", "md"],
    ]);
    expect(uploads[0]!.body).toMatchObject({ locales: ["es", "fr"], sourceLocale: "en" });

    const lock = readJson(path.join(root, "generic-translation.lock.json"));
    expect(lock.files["locales/en/common.json"]).toMatchObject({ format: "json", locales: ["es", "fr"] });

    // unchanged files are not uploaded again; --no-files skips them altogether
    await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(mock.requests.filter((r) => r.method === "POST" && r.path.endsWith("/files"))).toHaveLength(2);
    fs.writeFileSync(path.join(root, "locales/en/common.json"), JSON.stringify({ title: "Home" }));
    await cli(["translate", "--cwd", root, "--branch", "main", "--no-files"]);
    expect(mock.requests.filter((r) => r.method === "POST" && r.path.endsWith("/files"))).toHaveLength(2);
    await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(mock.requests.filter((r) => r.method === "POST" && r.path.endsWith("/files"))).toHaveLength(3);
    expect(readJson(path.join(root, "locales/es/common.json"))).toEqual({ title: "[es] Home" });
  });

  it("fails with exit code 5 when translations fail, and --ignore-errors writes what succeeded", async () => {
    await mock.stop();
    mock = await new MockGenericTranslation({ failSources: ["Save changes"] }).start();
    seed = mock.seed({ locales: ["es", "fr"] });
    writeFiles(root, {
      "generic-translation.config.json": { projectId: seed.projectId, baseUrl: mock.url, locales: ["es", "fr"], src: ["src/**/*.tsx"] },
      ".env.local": `GENERIC_TRANSLATION_API_KEY=${seed.apiKey}\n`,
    });
    const failed = await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(failed.code).toBe(5);
    expect(failed.stderr).toContain("2 translations failed");

    const partial = await cli(["translate", "--cwd", root, "--branch", "main", "--ignore-errors"]);
    expect(partial.code).toBe(0);
    const es = readJson(path.join(root, "public/_generic-translation/es.json"));
    expect(Object.keys(es)).toHaveLength(4);
    // the failed message is still pending in the lock, so the next run retries it
    const lock = readJson(path.join(root, "generic-translation.lock.json"));
    expect(lock.entries[specHash("Save changes")].locales).toEqual([]);
  });

  it("exits 1 with file:line:col on extraction errors", async () => {
    writeFiles(root, { "src/Bad.tsx": `import { T } from "@generic-translation/react";\nexport const Bad = ({ x }: { x: string }) => <T>Hi {x}</T>;\n` });
    const res = await cli(["translate", "--cwd", root]);
    expect(res.code).toBe(1);
    expect(res.stdout).toMatch(/src\/Bad\.tsx:2:\d+ error non_literal_child/);
    expect(mock.requests).toHaveLength(0);
  });

  it("maps API errors to helpful messages and exit codes", async () => {
    fs.writeFileSync(path.join(root, ".env.local"), "GENERIC_TRANSLATION_API_KEY=gt-api-wrong\n");
    const res = await cli(["translate", "--cwd", root, "--branch", "main"]);
    expect(res.code).toBe(3);
    expect(res.stderr).toContain("unauthenticated");
    expect(res.stderr).toContain("generic-translation login");

    const restricted = mock.createKey(seed.projectId, "read-only", ["project:read"]);
    const denied = await cli(["translate", "--cwd", root, "--branch", "main", "--api-key", restricted.key]);
    expect(denied.code).toBe(3);
    expect(denied.stderr).toContain("translations:enqueue");
  });

  it("exits 3 with a hint when no credentials exist", async () => {
    fs.rmSync(path.join(root, ".env.local"));
    const res = await cli(["translate", "--cwd", root, "--json"]);
    expect(res.code).toBe(3);
    expect(res.json.error.code).toBe("unauthenticated");
  });

  it("reports network failures with exit code 4", async () => {
    const res = await cli(["translate", "--cwd", root, "--branch", "main", "--api-url", "http://127.0.0.1:1"]);
    expect(res.code).toBe(4);
    expect(res.stderr.toLowerCase()).toContain("could not reach");
  });

  it("auto-detects the branch from CI environment variables", async () => {
    process.env.GITHUB_HEAD_REF = "feature/ci";
    expect((await cli(["translate", "--cwd", root])).code).toBe(0);
    expect(entryRequests()[0]!.body.branch).toBe("feature/ci");
  });
});

describe("split stages: upload / status / download / publish", () => {
  it("upload returns job ids; status shows them; download writes files", async () => {
    const up = await cli(["upload", "--cwd", root, "--branch", "main", "--json"]);
    expect(up.code).toBe(0);
    expect(up.json.jobIds).toHaveLength(1);
    expect(fs.existsSync(path.join(root, "public/_generic-translation/es.json"))).toBe(false);
    const jobId = up.json.jobIds[0];

    const status = await cli(["status", jobId, "--cwd", root, "--watch", "--json"]);
    expect(status.code).toBe(0);
    expect(status.json).toMatchObject({ id: jobId, status: "completed", total: 10, completed: 10 });

    const list = await cli(["status", "--cwd", root, "--json"]);
    expect(list.code).toBe(0);
    expect(list.json.jobs.map((j: any) => j.id)).toContain(jobId);

    const down = await cli(["download", "--cwd", root, "--branch", "main", "--json"]);
    expect(down.code).toBe(0);
    expect(down.json.outputs.map((o: any) => [o.locale, o.translated, o.missing])).toEqual([
      ["es", 5, 0],
      ["fr", 5, 0],
    ]);
    expect(Object.keys(readJson(path.join(root, "generic-translation.lock.json")).entries)).toHaveLength(5);

    const pub = await cli(["publish", "--cwd", root, "--locales", "es", "--json"]);
    expect(pub.code).toBe(0);
    expect(pub.json.published).toEqual(["es"]);
    expect(mock.published).toEqual([{ projectId: seed.projectId, locales: ["es"] }]);
  });

  it("download --job waits for the job first", async () => {
    const up = await cli(["upload", "--cwd", root, "--branch", "main", "--json"]);
    const down = await cli(["download", "--cwd", root, "--branch", "main", "--job", up.json.jobIds[0], "--json"]);
    expect(down.code).toBe(0);
    expect(down.json.outputs[0].missing).toBe(0);
  });
});
