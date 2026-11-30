import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { UniqueEntry } from "../src/extract/types.js";
import { emptyLock, lockPath, pendingEntries, readLock, updateLockEntries, writeLock } from "../src/lock.js";
import { compileLocalePattern, localePath, mapLocaleFiles } from "../src/paths.js";
import { chunk } from "../src/pipeline.js";
import { tmpDir, writeFiles } from "./helpers/harness.js";

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

describe("[locale] path mapping", () => {
  it("replaces every placeholder", () => {
    expect(localePath("public/_generic-translation/[locale].json", "fr")).toBe("public/_generic-translation/fr.json");
    expect(localePath("[locale]/x/[locale].md", "ja")).toBe("ja/x/ja.md");
  });

  it("only substitutes placeholder positions, not other path segments equal to the source locale", () => {
    const pattern = compileLocalePattern("content/en/[locale]/**/*.md", "en");
    expect(pattern.glob).toBe("content/en/en/**/*.md");
    expect(pattern.target("content/en/en/guide/en.md", "fr")).toBe("content/en/fr/guide/en.md");
  });

  it("handles placeholders inside file names and multiple placeholders", () => {
    const pattern = compileLocalePattern("i18n/[locale]/messages.[locale].json", "en-US");
    expect(pattern.target("i18n/en-US/messages.en-US.json", "pt-BR")).toBe("i18n/pt-BR/messages.pt-BR.json");
    expect(compileLocalePattern("./po/[locale].po", "en").target("po/en.po", "de")).toBe("po/de.po");
  });

  it("returns undefined for paths that do not match the pattern", () => {
    expect(compileLocalePattern("locales/[locale]/*.json", "en").target("locales/fr/a.json", "es")).toBeUndefined();
  });

  it("expands globs into source files and per-locale targets", async () => {
    const root = tmpDir();
    dirs.push(root);
    writeFiles(root, {
      "locales/en/a.json": "{}",
      "locales/en/b.json": "{}",
      "locales/en/skip.json": "{}",
      "locales/fr/a.json": "{}",
      "docs/en/guide/deep/x.md": "",
      "docs/en/node_modules/y.md": "",
    });
    const json = await mapLocaleFiles(root, ["locales/[locale]/*.json"], "en", ["locales/[locale]/skip.json"]);
    expect(json.map((m) => [m.source, m.target("ja")])).toEqual([
      ["locales/en/a.json", "locales/ja/a.json"],
      ["locales/en/b.json", "locales/ja/b.json"],
    ]);
    const md = await mapLocaleFiles(root, ["docs/[locale]/**/*.md", "docs/[locale]/guide/**/*.md"], "en");
    expect(md.map((m) => m.target("es"))).toEqual(["docs/es/guide/deep/x.md"]);
  });
});

const entry = (hash: string, source = hash): UniqueEntry => ({ hash, source, dataFormat: "ICU", locations: [] });

describe("generic-translation.lock.json", () => {
  it("lives next to the config", () => {
    expect(lockPath("/a/b/generic-translation.config.json")).toBe(path.join("/a/b", "generic-translation.lock.json"));
  });

  it("selects entries that are new or missing a locale", () => {
    const lock = emptyLock();
    lock.entries.a = { source: "a", locales: ["es", "fr"] };
    lock.entries.b = { source: "b", locales: ["es"] };
    const pending = pendingEntries(lock, [entry("a"), entry("b"), entry("c")], ["es", "fr"]);
    expect(pending.map((e) => e.hash)).toEqual(["b", "c"]);
    expect(pendingEntries(lock, [entry("a"), entry("b")], ["es"])).toEqual([]);
  });

  it("drops stale hashes and keeps locales from other runs", () => {
    const lock = emptyLock();
    lock.entries.a = { source: "a", locales: ["de", "es"] };
    lock.entries.stale = { source: "gone", locales: ["es"] };
    updateLockEntries(lock, [entry("a"), { ...entry("n", "new"), context: "ctx", id: "x.y" }], ["es", "fr"], (hash, locale) => hash === "a" || locale === "fr");
    expect(lock.entries).toEqual({
      a: { source: "a", locales: ["de", "es", "fr"] },
      n: { source: "new", context: "ctx", id: "x.y", locales: ["fr"] },
    });
  });

  it("round-trips sorted, and ignores locks from another project or version", () => {
    const root = tmpDir();
    dirs.push(root);
    const file = path.join(root, "generic-translation.lock.json");
    const lock = emptyLock("prj_1");
    lock.entries.z = { source: "z", locales: ["fr", "es", "es"] };
    lock.entries.a = { source: "a", locales: [] };
    lock.files["b.json"] = { format: "json", contentHash: "h", fileId: "fil_1", locales: ["fr", "de"] };
    writeLock(file, lock);
    const text = fs.readFileSync(file, "utf8");
    expect(text.indexOf('"a"')).toBeLessThan(text.indexOf('"z"'));
    expect(readLock(file, "prj_1").entries.z!.locales).toEqual(["es", "fr"]);
    expect(readLock(file, "prj_1").files["b.json"]!.locales).toEqual(["de", "fr"]);
    expect(readLock(file, "prj_other").entries).toEqual({});
    expect(readLock(file, "current").entries.z).toBeDefined();

    fs.writeFileSync(file, JSON.stringify({ version: 99, entries: { a: {} } }));
    expect(readLock(file).entries).toEqual({});
    fs.writeFileSync(file, "not json");
    expect(readLock(file)).toEqual(emptyLock());
  });

  it("never records the `current` alias as the project id", () => {
    const root = tmpDir();
    dirs.push(root);
    const file = path.join(root, "generic-translation.lock.json");
    writeLock(file, emptyLock("current"));
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual({ version: 1, entries: {}, files: {} });
  });
});

describe("chunking", () => {
  it("splits into slices of at most n", () => {
    expect(chunk([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]);
    expect(chunk([], 2000)).toEqual([]);
  });
});
