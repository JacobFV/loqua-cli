import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { extractFromSource } from "../src/extract/source.js";
import { extractProject } from "../src/extract/index.js";
import { specHash } from "./helpers/harness.js";

const dir = path.join(__dirname, "fixtures", "node");
const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
const summary = (r: ReturnType<typeof extractFromSource>) => r.entries.map((e) => [e.kind, e.source, e.context ?? null, e.id ?? null]);

describe("@generic-translation/node extraction", () => {
  it("extracts msg() descriptors with context and id", () => {
    const r = extractFromSource(read("messages.ts"), "messages.ts");
    expect(r.diagnostics).toEqual([]);
    expect(summary(r)).toEqual([
      ["msg", "Welcome back, {name}!", null, null],
      ["msg", "Your invoice for {month}", "email subject", "invoice.subject"],
      ["msg", "Pay now", "email button", null],
    ]);
    expect(r.entries[1]!.hash).toBe(specHash("Your invoice for {month}", "email subject"));
  });

  it("extracts getGenericTranslation() t, t.resolve, req.t, destructured req t, withRequestLocale and Hono c.get('t')", () => {
    const r = extractFromSource(read("server.ts"), "server.ts");
    expect(r.diagnostics).toEqual([]);
    expect(r.entries.map((e) => e.source)).toEqual([
      "Hello {name}, you have {count, plural, one {# message} other {# messages}}.",
      "Your cart is empty.",
      "Save",
      "A brand new string {n}",
      "Fresh bread daily",
      "Served in {locale}",
      "Hello from Hono!",
    ]);
    const save = r.entries.find((e) => e.source === "Save")!;
    expect(save.context).toBe("button label");
    expect(save.id).toBe("actions.save");
    expect(save.hash).toBe(specHash("Save", "button label"));
  });

  it("never extracts tx() (runtime-only) and accepts descriptors passed to t()", () => {
    const r = extractFromSource(read("server.ts"), "server.ts");
    expect(r.entries.some((e) => e.source.includes("User generated"))).toBe(false);
    expect(r.diagnostics.filter((d) => d.code === "dynamic_t_argument")).toEqual([]);
  });

  it("handles CommonJS require and request.t in Fastify-style handlers", () => {
    const r = extractFromSource(read("routes.js"), "routes.js");
    expect(r.diagnostics).toEqual([]);
    expect(summary(r)).toEqual([
      ["msg", "Goodbye!", null, null],
      ["t", "See you soon", null, null],
    ]);
  });

  it("does not treat req.t as Generic Translation in files that never import @generic-translation/node", () => {
    const r = extractFromSource(`import { useGenericTranslation } from "@generic-translation/react";\nexport const f = (req) => req.t("not ours");\n`, "a.ts");
    expect(r.entries).toEqual([]);
  });

  it("still reports dynamic msg() arguments and contexts", () => {
    const r = extractFromSource(`import { msg } from "@generic-translation/node";\nexport const a = msg(text);\nexport const b = msg("Hi", { context: ctx });\n`, "a.ts");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["dynamic_t_argument", "dynamic_context"]);
  });

  it("a local t(variable) that is not a descriptor is still an error in React code", () => {
    const r = extractFromSource(`import { useGenericTranslation } from "@generic-translation/react";\nexport function C({ k }) { const t = useGenericTranslation(); return t(k); }\n`, "c.tsx");
    expect(r.diagnostics.map((d) => d.code)).toEqual(["dynamic_t_argument"]);
  });

  it("scans a whole Node project", async () => {
    const result = await extractProject(dir, { src: ["**/*.{ts,js}"] });
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.filesWithMessages).toBe(3);
    expect(result.unique).toHaveLength(12);
  });
});

describe("React re-exporting packages", () => {
  it.each(["@generic-translation/react-native", "@generic-translation/tanstack-start", "@generic-translation/tanstack-start/server"])("treats %s exactly like @generic-translation/react", (mod) => {
    const code = `import { T, Var, useGenericTranslation } from "${mod}";\nexport function C({ name }) {\n  const t = useGenericTranslation();\n  return <T context="x">Hi <b><Var name="name">{name}</Var></b> {t("Save")}</T>;\n}\n`;
    const r = extractFromSource(code.replace(` {t("Save")}`, ""), "c.tsx");
    expect(r.diagnostics).toEqual([]);
    expect(r.entries.map((e) => e.source)).toEqual(["Hi <0>{name}</0>"]);
    const r2 = extractFromSource(`import { useGenericTranslation } from "${mod}";\nexport function C() { const t = useGenericTranslation(); return t("Save"); }\n`, "c.ts");
    expect(r2.entries.map((e) => e.source)).toEqual(["Save"]);
  });
});
