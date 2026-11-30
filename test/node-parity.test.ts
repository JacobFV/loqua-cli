import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { extractProject } from "../src/extract/index.js";

/**
 * Messages extracted from @loqua/node code must hash exactly like the runtime does
 * (`hashSourceSync({ source, context })`). Uses the built ../node dist; skipped when absent.
 */
const nodeDist = path.resolve(__dirname, "../../node/dist/index.js");
const available = fs.existsSync(nodeDist);

interface NodeRuntime {
  msg(message: string, options?: { context?: string; id?: string }): { hash: string };
  initializeLoqua(options: Record<string, unknown>): void;
  resetLoqua(): void;
  getLoqua(locale?: string): Promise<(message: string, values?: Record<string, unknown>) => string>;
}

describe.skipIf(!available)("parity with the @loqua/node runtime", () => {
  it("msg() and t() look up exactly the hashes the CLI extracts", async () => {
    const runtime = (await import(pathToFileURL(nodeDist).href)) as NodeRuntime;
    const { unique } = await extractProject(path.join(__dirname, "fixtures", "node"), { src: ["**/*.{ts,js}"] });
    expect(unique.length).toBeGreaterThan(5);

    const translations: Record<string, string> = {};
    for (const entry of unique) translations[entry.hash] = `ES ${entry.source}`;
    runtime.resetLoqua();
    runtime.initializeLoqua({ defaultLocale: "en", locales: ["es"], loadTranslations: async () => translations, onError: () => {} });
    const t = await runtime.getLoqua("es");

    for (const entry of unique) {
      expect(runtime.msg(entry.source, entry.context ? { context: entry.context } : {}).hash).toBe(entry.hash);
      const values: Record<string, unknown> = { name: "Ada", count: 2, month: "May", n: 1, locale: "es" };
      if (entry.context) values.$context = entry.context;
      expect(t(entry.source, values)).toMatch(/^ES /);
    }
    runtime.resetLoqua();
  });
});
