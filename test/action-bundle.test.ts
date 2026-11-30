import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs helper shared with scripts/build-action.mjs
import { sourceHash } from "../scripts/action-hash.mjs";

const root = path.join(__dirname, "..");
const bundle = path.join(root, "action", "dist", "cli.cjs");

describe("action/dist/cli.cjs (the bundle the GitHub Action runs)", () => {
  it("exists and is up to date with src/ (run `pnpm build` and commit it)", () => {
    expect(fs.existsSync(bundle)).toBe(true);
    const head = fs.readFileSync(bundle, "utf8").slice(0, 300);
    const embedded = /generic-translation-action-build: ([0-9a-f]{16})/.exec(head)?.[1];
    expect(embedded, "action/dist/cli.cjs is stale: run `pnpm build` and commit the result").toBe((sourceHash as (r: string) => string)(root));
  });

  it("runs with plain node from a directory without node_modules", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "generic-translation-action-"));
    try {
      const copy = path.join(dir, "cli.cjs");
      fs.copyFileSync(bundle, copy);
      const env = { ...process.env, NODE_PATH: "" };
      const help = execFileSync(process.execPath, [copy, "--help"], { cwd: dir, encoding: "utf8", env });
      expect(help).toContain("Usage: generic-translation");
      fs.mkdirSync(path.join(dir, "app", "src"), { recursive: true });
      fs.writeFileSync(path.join(dir, "app", "generic-translation.config.json"), JSON.stringify({ locales: ["es"], src: ["src/**/*.{tsx,vue}"] }));
      fs.writeFileSync(path.join(dir, "app", "src", "a.tsx"), `import { T } from "@generic-translation/react";\nexport const A = () => <T>Hello <b>world</b></T>;\n`);
      fs.writeFileSync(path.join(dir, "app", "src", "B.vue"), `<template><T>Bonjour <b>Vue</b></T></template>\n`);
      execFileSync(process.execPath, [copy, "extract", "--cwd", path.join(dir, "app")], { cwd: dir, encoding: "utf8", env });
      const out = JSON.parse(fs.readFileSync(path.join(dir, "app", "public", "_generic-translation", "en.json"), "utf8")) as Record<string, string>;
      expect(Object.values(out).sort()).toEqual(["Bonjour <0>Vue</0>", "Hello <0>world</0>"]);
      const text = fs.readFileSync(bundle, "utf8");
      expect(text).not.toMatch(/require\(["'](@babel\/parser|commander|picocolors|picomatch|tinyglobby|@generic-translation\/core)["']\)/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
