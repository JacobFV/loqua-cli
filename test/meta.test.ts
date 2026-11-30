import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractDictionary } from "../src/extract/dictionary.js";
import { extractFromSource } from "../src/extract/source.js";
import { VERSION } from "../src/version.js";
import { cli, specHash } from "./helpers/harness.js";

const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, "../package.json"), "utf8")) as { version: string; bin: Record<string, string> };

describe("package metadata", () => {
  it("VERSION matches package.json", () => {
    expect(VERSION).toBe(pkg.version);
  });

  it("prints the version and help", async () => {
    expect((await cli(["--version"])).code).toBe(0);
    const help = await cli(["translate", "--help"]);
    expect(help.code).toBe(0);
  });

  it("unknown commands are usage errors (exit 2)", async () => {
    expect((await cli(["frobnicate"])).code).toBe(2);
  });

  const bin = path.join(__dirname, "..", pkg.bin["generic-translation"]!);
  it.skipIf(!fs.existsSync(bin))("the built binary runs standalone (core is bundled)", () => {
    const out = execFileSync(process.execPath, [bin, "--help"], { encoding: "utf8" });
    expect(out).toContain("Usage: generic-translation");
    for (const cmd of ["init", "login", "logout", "whoami", "extract|generate", "validate", "translate", "upload", "status", "download", "publish", "configure", "keys", "projects", "locales", "api"]) {
      expect(out).toContain(cmd);
    }
    const bundle = fs.readdirSync(path.dirname(bin)).map((f) => fs.readFileSync(path.join(path.dirname(bin), f), "utf8")).join("\n");
    expect(bundle).not.toMatch(/from ["']@generic-translation\/core["']/);
  });
});

describe("GitHub Action", () => {
  const text = fs.readFileSync(path.join(__dirname, "../action/action.yml"), "utf8");
  it("is a composite action with the documented inputs", () => {
    expect(text).toMatch(/^ {2}using: composite$/m);
    for (const input of ["api-key", "project-id", "config", "publish", "branch-prefix"]) expect(text).toMatch(new RegExp(`^  ${input}:$`, "m"));
    expect(text).toContain("translate --config");
    expect(text).toContain("gh pr create");
  });
  it("runs the bundled CLI by default and npx @generic-translation/cli only when cli-version is set", () => {
    expect(text).toContain(`node "$GITHUB_ACTION_PATH/dist/cli.cjs"`);
    expect(text).toContain(`npx --yes "@generic-translation/cli@\${INPUT_CLI_VERSION}"`);
    expect(text).not.toMatch(/npx[^\n]*\bgeneric-translation@/);
    expect(text).toMatch(/^ {2}cli-version:\n(?:.*\n){2} {4}default: ""$/m);
  });
  it("never interpolates inputs directly into shell scripts", () => {
    const runBlocks = text.split(/^\s+run: \|$/m).slice(1).map((block) => block.split(/^\s{4}- name:/m)[0]!);
    expect(runBlocks).toHaveLength(3);
    for (const block of runBlocks) expect(block).not.toContain("${{");
  });
});

describe("dictionary extraction", () => {
  it("flattens nested ids and reads [message, { context }] leaves", () => {
    const text = JSON.stringify({ nav: { home: "Home", about: ["About", { context: "menu" }] }, greet: "Hi {name}" }, null, 2);
    const r = extractDictionary(text, "dictionary.json");
    expect(r.diagnostics).toEqual([]);
    expect(r.entries.map((e) => [e.id, e.source, e.context, e.hash])).toEqual([
      ["nav.home", "Home", undefined, specHash("Home")],
      ["nav.about", "About", "menu", specHash("About", "menu")],
      ["greet", "Hi {name}", undefined, specHash("Hi {name}")],
    ]);
    expect(r.entries[1]!.line).toBe(4);
    expect([...r.ids]).toEqual(["nav.home", "nav.about", "greet"]);
  });

  it("reports bad leaves and invalid ICU with locations", () => {
    const text = `{\n  "a": 5,\n  "b": ["x", "y"],\n  "c": "Broken {",\n  "d": ["ok", { "context": 1 }]\n}`;
    const r = extractDictionary(text, "dictionary.json");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics.map((d) => [d.code, d.line])).toEqual([
      ["invalid_dictionary", 2],
      ["invalid_dictionary", 3],
      ["invalid_icu", 4],
      ["invalid_dictionary", 5],
    ]);
    expect(extractDictionary("[]", "d.json").diagnostics[0]!.message).toContain("JSON object");
    expect(extractDictionary("{", "d.json").diagnostics[0]!.message).toContain("not valid JSON");
  });

  it("warns about d() ids missing from the dictionary", () => {
    const r = extractFromSource(
      `import { useDictionary } from "@generic-translation/react";\nexport function N() {\n  const d = useDictionary();\n  return [d("nav.home"), d("nav.missing"), d(dynamicId)];\n}`,
      "n.tsx",
      { dictionaryIds: new Set(["nav.home"]) },
    );
    expect(r.entries).toEqual([]);
    expect(r.diagnostics.map((d) => [d.code, d.severity, d.line])).toEqual([["unknown_dictionary_id", "warning", 4]]);
  });
});
