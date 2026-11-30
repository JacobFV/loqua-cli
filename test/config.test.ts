import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ConfigError, DEFAULT_OUTPUT, DEFAULT_SRC, loadConfig, normalizeConfig, parseLocaleList, writeConfig } from "../src/config.js";
import { resolveContext } from "../src/context.js";
import { writeCredentials } from "../src/credentials.js";
import { ensureGitignored, loadEnv, parseEnv, upsertEnvFile } from "../src/env.js";
import { detectFramework, describeFramework } from "../src/framework.js";
import { isolateEnv, tmpDir, writeFiles } from "./helpers/harness.js";

const dirs: string[] = [];
const mk = () => {
  const d = tmpDir();
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

function problems(input: unknown): string[] {
  try {
    normalizeConfig(input);
  } catch (err) {
    expect(err).toBeInstanceOf(ConfigError);
    return (err as ConfigError).problems;
  }
  return [];
}

describe("normalizeConfig", () => {
  it("applies defaults to an empty config", () => {
    expect(normalizeConfig({})).toEqual({ defaultLocale: "en", locales: [], src: DEFAULT_SRC, output: DEFAULT_OUTPUT, publish: false, files: {}, projectId: undefined, baseUrl: undefined, dictionary: undefined });
  });

  it("accepts the spec's example config", () => {
    const config = normalizeConfig({
      projectId: "prj_123",
      baseUrl: "https://generic-translation-api.jacobfv123.workers.dev/",
      defaultLocale: "en",
      locales: ["es", "fr", "ja"],
      src: ["src/**/*.{ts,tsx,js,jsx}", "app/**/*.{ts,tsx,js,jsx}"],
      dictionary: "dictionary.json",
      output: "public/_generic-translation/[locale].json",
      publish: false,
      files: { json: { include: ["locales/[locale]/*.json"] }, md: { include: ["docs/[locale]/**/*.md"] } },
    });
    expect(config.baseUrl).toBe("https://generic-translation-api.jacobfv123.workers.dev");
    expect(config.locales).toEqual(["es", "fr", "ja"]);
    expect(config.files.md).toEqual({ include: ["docs/[locale]/**/*.md"] });
  });

  it("standardizes locales, dedupes them, and drops the default locale from targets", () => {
    const config = normalizeConfig({ defaultLocale: "en_us", locales: ["es", "ES", "pt_br", "en-US", "zh_hans"] });
    expect(config.defaultLocale).toBe("en-US");
    expect(config.locales).toEqual(["es", "pt-BR", "zh-Hans"]);
  });

  it("accepts a single src string and format aliases", () => {
    const config = normalizeConfig({ src: "lib/**/*.ts", files: { yml: { include: ["i18n/[locale].yml"] } } });
    expect(config.src).toEqual(["lib/**/*.ts"]);
    expect(config.files.yaml).toEqual({ include: ["i18n/[locale].yml"] });
  });

  it("lists every problem at once", () => {
    const list = problems({
      projectId: 5,
      baseUrl: "ftp://x",
      defaultLocale: "not a locale",
      locales: ["es", "??"],
      src: [1],
      output: "public/out.json",
      publish: "yes",
      files: { exe: { include: ["a/[locale]"] }, json: { include: ["locales/*.json"] }, md: {} },
      extra: true,
    });
    expect(list).toEqual([
      'unknown field "extra"',
      '"projectId" must be a non-empty string',
      '"baseUrl" must be an http(s) URL',
      '"defaultLocale" must be a valid BCP 47 locale (got "not a locale")',
      '"locales" contains an invalid locale: "??"',
      '"src" must be an array of glob patterns',
      '"output" must be a path containing the "[locale]" placeholder, e.g. "public/_generic-translation/[locale].json"',
      '"publish" must be true or false',
      expect.stringContaining('"files.exe" is not a supported format'),
      '"files.json.include" pattern "locales/*.json" must contain the "[locale]" placeholder',
      '"files.md.include" must be a non-empty array of glob patterns',
    ]);
  });

  it("rejects non-objects", () => {
    expect(problems([])).toEqual(["the file must contain a JSON object"]);
    expect(problems("x")).toEqual(["the file must contain a JSON object"]);
  });
});

describe("loadConfig / writeConfig", () => {
  it("walks up from the cwd to find generic-translation.config.json", () => {
    const root = mk();
    writeFiles(root, { "generic-translation.config.json": { locales: ["fr"] }, "packages/app/src/x.ts": "" });
    const loaded = loadConfig({ cwd: path.join(root, "packages/app/src") });
    expect(loaded.exists).toBe(true);
    expect(loaded.root).toBe(root);
    expect(loaded.config.locales).toEqual(["fr"]);
  });

  it("falls back to defaults rooted at the cwd, or fails when required", () => {
    const root = mk();
    const loaded = loadConfig({ cwd: root });
    expect(loaded.exists).toBe(false);
    expect(loaded.root).toBe(root);
    expect(() => loadConfig({ cwd: root, required: true })).toThrow(/No generic-translation.config.json found/);
    expect(() => loadConfig({ cwd: root, configPath: "nope.json" })).toThrow(/Config file not found/);
  });

  it("reports JSON syntax errors and validation errors with the file name", () => {
    const root = mk();
    writeFiles(root, { "bad.json": "{ nope", "invalid.json": { locales: "es" } });
    expect(() => loadConfig({ cwd: root, configPath: "bad.json" })).toThrow(/Could not parse .*bad\.json/);
    expect(() => loadConfig({ cwd: root, configPath: "invalid.json" })).toThrow(/Invalid invalid\.json:\n {2}- "locales" must be an array/);
  });

  it("writes keys in a stable order", () => {
    const root = mk();
    const file = path.join(root, "generic-translation.config.json");
    writeConfig(file, { output: "o/[locale].json", locales: ["es"], projectId: "prj_1", defaultLocale: "en" });
    expect(Object.keys(JSON.parse(fs.readFileSync(file, "utf8")))).toEqual(["projectId", "defaultLocale", "locales", "output"]);
  });
});

describe("parseLocaleList", () => {
  it("splits on commas and whitespace and standardizes", () => {
    expect(parseLocaleList("es, fr ja,pt_br")).toEqual(["es", "fr", "ja", "pt-BR"]);
    expect(parseLocaleList(["es", "es"])).toEqual(["es"]);
    expect(parseLocaleList(undefined)).toBeUndefined();
  });
  it("throws a usage error on junk", () => {
    expect(() => parseLocaleList("es,klingon!")).toThrow(/"klingon!" is not a valid locale code/);
  });
});

describe("dotenv handling", () => {
  it("parses the usual dotenv syntax", () => {
    expect(parseEnv(`# comment\nA=1\nexport B="two words"\nC='x # y'\nD=plain # trailing\nE=\n  bad line\n`)).toEqual({ A: "1", B: "two words", C: "x # y", D: "plain", E: "" });
  });

  it("prefers the shell over .env.local over .env", () => {
    const root = mk();
    writeFiles(root, { ".env": "A=env\nB=env\nC=env\n", ".env.local": "A=local\nB=local\n" });
    expect(loadEnv([root], { A: "shell" })).toMatchObject({ A: "shell", B: "local", C: "env" });
  });

  it("upserts variables without touching other lines", () => {
    const root = mk();
    const file = path.join(root, ".env.local");
    fs.writeFileSync(file, "OTHER=1\nGENERIC_TRANSLATION_API_KEY=old\n");
    upsertEnvFile(file, { GENERIC_TRANSLATION_API_KEY: "gt-api-new", GENERIC_TRANSLATION_PROJECT_ID: "prj_1" });
    expect(fs.readFileSync(file, "utf8")).toBe("OTHER=1\nGENERIC_TRANSLATION_API_KEY=gt-api-new\nGENERIC_TRANSLATION_PROJECT_ID=prj_1\n");
  });

  it("adds .env.local to .gitignore unless already covered", () => {
    const root = mk();
    expect(ensureGitignored(root, ".env.local")).toBe(true);
    expect(fs.readFileSync(path.join(root, ".gitignore"), "utf8")).toContain(".env.local");
    expect(ensureGitignored(root, ".env.local")).toBe(false);

    const other = mk();
    fs.writeFileSync(path.join(other, ".gitignore"), "node_modules\n.env*\n");
    expect(ensureGitignored(other, ".env.local")).toBe(false);
    const third = mk();
    fs.writeFileSync(path.join(third, ".gitignore"), "node_modules");
    expect(ensureGitignored(third, ".env.local")).toBe(true);
    expect(fs.readFileSync(path.join(third, ".gitignore"), "utf8")).toBe("node_modules\n\n# Generic Translation credentials\n.env.local\n");
  });
});

describe("auth resolution order: --api-key > GENERIC_TRANSLATION_API_KEY (shell, .env.local, .env) > stored session", () => {
  it("picks the highest-priority source", () => {
    const root = mk();
    const restore = isolateEnv({ GENERIC_TRANSLATION_CONFIG_DIR: path.join(root, "cfg") });
    try {
      writeCredentials({ token: "gt-sess-stored" });
      expect(resolveContext({ cwd: root }).auth).toEqual({ token: "gt-sess-stored", source: "session", kind: "session" });

      writeFiles(root, { ".env": "GENERIC_TRANSLATION_API_KEY=gt-api-dotenv\n" });
      expect(resolveContext({ cwd: root }).auth?.token).toBe("gt-api-dotenv");
      writeFiles(root, { ".env.local": "GENERIC_TRANSLATION_API_KEY=gt-api-local\nGENERIC_TRANSLATION_PROJECT_ID=prj_env\n" });
      const ctx = resolveContext({ cwd: root });
      expect(ctx.auth).toEqual({ token: "gt-api-local", source: "env", kind: "api-key" });
      expect(ctx.projectId).toBe("prj_env");

      process.env.GENERIC_TRANSLATION_API_KEY = "gt-api-shell";
      expect(resolveContext({ cwd: root }).auth?.token).toBe("gt-api-shell");
      expect(resolveContext({ cwd: root, apiKey: "gt-api-flag", projectId: "prj_flag" })).toMatchObject({ auth: { token: "gt-api-flag", source: "flag" }, projectId: "prj_flag" });
    } finally {
      restore();
    }
  });

  it("stores credentials with mode 0600", () => {
    const root = mk();
    const restore = isolateEnv({ GENERIC_TRANSLATION_CONFIG_DIR: path.join(root, "cfg") });
    try {
      const file = writeCredentials({ token: "gt-sess-x" });
      expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      restore();
    }
  });

  it("uses `current` as the project for a bare API key, and flag overrides for locales", () => {
    const root = mk();
    const restore = isolateEnv();
    try {
      writeFiles(root, { "generic-translation.config.json": { defaultLocale: "en", locales: ["es"] } });
      const ctx = resolveContext({ cwd: root, apiKey: "gt-api-x", locales: "fr,en,de", defaultLocale: "en" });
      expect(ctx.projectId).toBe("current");
      expect(ctx.config.locales).toEqual(["fr", "de"]);
    } finally {
      restore();
    }
  });
});

describe("framework detection", () => {
  const cases: [string, Record<string, string | object>, string][] = [
    ["next app router", { "package.json": { dependencies: { next: "15", react: "19" } }, "app/page.tsx": "" }, "next-app"],
    ["next app router under src", { "package.json": { dependencies: { next: "15" } }, "src/app/page.tsx": "" }, "next-app"],
    ["next pages router", { "package.json": { dependencies: { next: "14" } }, "pages/index.tsx": "" }, "next-pages"],
    ["vite", { "package.json": { dependencies: { react: "19" }, devDependencies: { vite: "6", "@vitejs/plugin-react": "4" } } }, "vite"],
    ["cra", { "package.json": { dependencies: { react: "18", "react-scripts": "5" } } }, "cra"],
    ["remix", { "package.json": { dependencies: { "@remix-run/react": "2" } } }, "remix"],
    ["react router", { "package.json": { devDependencies: { "@react-router/dev": "7" } } }, "react-router"],
    ["plain react", { "package.json": { dependencies: { react: "19" } } }, "react"],
    ["tanstack start", { "package.json": { dependencies: { react: "19", "@tanstack/react-start": "1" } } }, "tanstack-start"],
    ["react native", { "package.json": { dependencies: { react: "19", "react-native": "0.76" } } }, "react-native"],
    ["expo", { "package.json": { dependencies: { react: "19", expo: "52" } } }, "react-native"],
    ["vue", { "package.json": { dependencies: { vue: "3" }, devDependencies: { vite: "6" } } }, "vue"],
    ["nuxt", { "package.json": { dependencies: { nuxt: "3" } } }, "vue"],
    ["node", { "package.json": { dependencies: { express: "5" } } }, "node"],
    ["no package.json", {}, "node"],
  ];
  it.each(cases)("%s", (_name, files, expected) => {
    const root = mk();
    writeFiles(root, files);
    expect(detectFramework(root)).toBe(expected);
  });

  it("suggests src globs for directories that exist", () => {
    const root = mk();
    writeFiles(root, { "app/page.tsx": "", "components/x.tsx": "" });
    expect(describeFramework("next-app", root).src).toEqual(["app/**/*.{ts,tsx,js,jsx}", "components/**/*.{ts,tsx,js,jsx}"]);
    writeFiles(root, { "src/app/page.tsx": "" });
    expect(describeFramework("next-app", root).src[0]).toBe("src/**/*.{ts,tsx,js,jsx}");
  });

  it("includes .vue files when Vue is detected", () => {
    const root = mk();
    writeFiles(root, { "package.json": { dependencies: { vue: "3" } }, "src/App.vue": "" });
    expect(describeFramework("vue", root).src).toEqual(["src/**/*.{ts,tsx,js,jsx,vue}"]);
    expect(describeFramework("vue", root).packages).toEqual(["@generic-translation/vue"]);
  });

  it("adds server directories when a Node backend is detected", () => {
    const root = mk();
    writeFiles(root, { "package.json": { dependencies: { vue: "3", express: "5" } }, "src/App.vue": "", "server/index.ts": "", "api/x.ts": "" });
    const info = describeFramework("vue", root);
    expect(info.src).toEqual(["src/**/*.{ts,tsx,js,jsx,vue}", "server/**/*.{ts,tsx,js,jsx,vue}", "api/**/*.{ts,tsx,js,jsx,vue}"]);
    expect(info.packages).toEqual(["@generic-translation/vue", "@generic-translation/node"]);
    const react = mk();
    writeFiles(react, { "package.json": { dependencies: { react: "19", fastify: "5" } }, "src/main.tsx": "", "src/server/app.ts": "", "routes/a.ts": "" });
    expect(describeFramework("react", react).src).toEqual(["src/**/*.{ts,tsx,js,jsx}", "routes/**/*.{ts,tsx,js,jsx}"]);
    const node = mk();
    writeFiles(node, { "package.json": { dependencies: { express: "5" } }, "server/index.js": "", "lib/x.js": "" });
    expect(describeFramework("node", node).src).toEqual(["lib/**/*.{ts,tsx,js,jsx}", "server/**/*.{ts,tsx,js,jsx}"]);
  });
});
