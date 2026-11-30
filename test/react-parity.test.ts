import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { extractFromSource } from "../src/extract/source.js";
import { extractProject } from "../src/extract/index.js";

/**
 * Cross-check against the real runtime: compile the fixture, render each case to React elements,
 * and ask @generic-translation/react what `<T>` would serialize. The CLI's static extraction must agree byte
 * for byte. Skipped when ../react has not been built.
 */
const reactDist = path.resolve(__dirname, "../../react/dist/index.js");
const available = fs.existsSync(reactDist);
const tmp = path.join(__dirname, ".tmp-parity");

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe.skipIf(!available)("parity with the @generic-translation/react runtime", () => {
  it("static extraction of every fixture case equals runtime serialization", async (ctx) => {
    // Typed locally so `tsc` passes in a standalone checkout where ../react does not exist.
    const runtimeModule = (await import(process.env.GENERIC_TRANSLATION_REACT_ENTRY ?? "@generic-translation/react")) as {
      serializeChildren?: (children: never, context?: string) => { message: string; hash: string } | null;
    };
    // Older builds of @generic-translation/react do not export the serialization helper yet.
    if (typeof runtimeModule.serializeChildren !== "function") return ctx.skip();
    const { serializeChildren } = runtimeModule;
    const esbuild = await import("esbuild");
    const file = path.join(__dirname, "fixtures", "shapes.tsx");
    const source = fs.readFileSync(file, "utf8");
    const compiled = await esbuild.transform(source, { loader: "tsx", jsx: "automatic", format: "esm", target: "es2022" });
    fs.mkdirSync(tmp, { recursive: true });
    const out = path.join(tmp, "shapes.mjs");
    fs.writeFileSync(out, compiled.code);

    const mod = (await import(pathToFileURL(out).href)) as { cases: Record<string, () => { props: { children?: unknown; context?: string } }> };

    const extracted = extractFromSource(source, "shapes.tsx").entries;
    const names = Object.keys(mod.cases);
    expect(extracted).toHaveLength(names.length);

    names.forEach((name, index) => {
      const element = mod.cases[name]!();
      const runtime = serializeChildren(element.props.children as never, element.props.context);
      expect(runtime, name).not.toBeNull();
      expect({ name, message: extracted[index]!.source, hash: extracted[index]!.hash }).toEqual({ name, message: runtime!.message, hash: runtime!.hash });
    });
  });
});

const example = path.resolve(__dirname, "../../react/examples/vite-app");
const exampleReady = fs.existsSync(path.join(example, "src")) && fs.readdirSync(path.join(example, "src")).length > 0;

describe.skipIf(!exampleReady)("the @generic-translation/react example app as a fixture", () => {
  it("extracts messages without errors", async () => {
    const result = await extractProject(example, { src: ["src/**/*.{ts,tsx,js,jsx}"], dictionary: fs.existsSync(path.join(example, "dictionary.json")) ? "dictionary.json" : undefined });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.unique.length).toBeGreaterThan(0);
    for (const entry of result.unique) expect(entry.hash).toMatch(/^[0-9a-f]{32}$/);
  });

  // The example ships hand-curated translation maps keyed by the hashes the React runtime
  // computes. Every key there must be a hash the CLI extracts from the same source.
  const esMap = path.join(example, "public/_generic-translation/es.json");
  it.skipIf(!fs.existsSync(esMap))("extracts exactly the hashes the example's translation maps are keyed by", async () => {
    const result = await extractProject(example, { src: ["src/**/*.{ts,tsx,js,jsx}"], dictionary: fs.existsSync(path.join(example, "dictionary.json")) ? "dictionary.json" : undefined });
    const extracted = result.unique.map((e) => e.hash).sort();
    const shipped = Object.keys(JSON.parse(fs.readFileSync(esMap, "utf8")) as Record<string, string>).sort();
    expect(shipped.filter((hash) => !extracted.includes(hash))).toEqual([]);
    expect(extracted.filter((hash) => !shipped.includes(hash))).toEqual([]);
  });
});
