import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashSourceSync } from "@generic-translation/core";
import { extractFromSource } from "../src/extract/source.js";
import { specHash } from "./helpers/harness.js";

const fixture = (name: string) => fs.readFileSync(path.join(__dirname, "fixtures", name), "utf8");

/** Wrap a JSX snippet in a module that imports the whole Generic Translation surface. */
function jsx(body: string, imports = `import { T, Var, Num, Currency, DateTime, Plural, Branch } from "@generic-translation/react";`) {
  return extractFromSource(`${imports}\nexport const X = () => (${body});\n`, "x.tsx");
}

function messages(result: ReturnType<typeof extractFromSource>) {
  return result.entries.map((e) => e.source);
}

describe("JSX -> message (expectations written from the spec's serialization rules)", () => {
  // Order matches the `cases` object in the fixture.
  const expected: [name: string, message: string, context?: string, id?: string][] = [
    ["plain", "Hello, world!"],
    ["element", "Hello <0>world</0>!"],
    ["nested", "Read the <0>docs <1>now</1></0> or <2>skip</2>."],
    ["selfClosing", "Line one<0/>Line two <1/>"],
    ["multiline", "This sentence spans several lines and keeps single spaces."],
    ["stringExpr", "Hello <0>there</0>! ok"],
    ["varNamed", "Hello {name}, welcome back."],
    ["varAuto", "{v0} sent {v1, number} files on {v2, date, medium} for {v3, number, ::currency/EUR}"],
    ["varKinds", "{count, number} / {price, number, ::currency/USD} / {p2, number, ::currency/USD} / {when, date, medium}"],
    ["plural", "You have {n, plural, =0 {no messages} one {{n, number} message} other {{n, number} messages}}."],
    ["pluralChildren", "{n, plural, one {One item} other {Many <0>items</0>}}"],
    ["pluralNamedAuto", "{files, plural, one {{v0} has a file} other {{v1} has files}} and <0>more</0>"],
    ["branch", "{branch, select, admin {Welcome, administrator} editor {<0>Editor mode</0>} other {Welcome, guest}}"],
    ["branchNamedOther", "{role, select, admin {Hi {name}} other {Hi stranger}}"],
    ["context", "Save", "button label", "save.button"],
    ["contextExpr", "Save", "menu item"],
    ["escaping", "It's '{'curly'}' time & 100% '<'fun> #1"],
    ["fragments", "Inside <0>fragment</0> and plain<1> keyed</1>"],
    ["emptyElement", "Before <0/> after "],
    ["entities", "Café au lait — 5 €"],
    ["component", "Click <0>here</0>"],
    ["inPluralHash", "{n, plural, one {Issue '#'1 only} other {Issues '#' many}}"],
  ];
  const result = extractFromSource(fixture("shapes.tsx"), "shapes.tsx");

  it("extracts one entry per <T>, with no errors", () => {
    expect(result.diagnostics.filter((d) => d.severity === "error")).toEqual([]);
    expect(result.entries).toHaveLength(expected.length);
  });

  it.each(expected.map((row, index) => [row[0], index] as const))("%s", (_name, index) => {
    const [, message, context, id] = expected[index]!;
    const entry = result.entries[index]!;
    expect(entry.source).toBe(message);
    expect(entry.context).toBe(context);
    expect(entry.id).toBe(id);
    expect(entry.kind).toBe("jsx");
    expect(entry.dataFormat).toBe("ICU");
    // sha256(JSON.stringify([dataFormat, source, context ?? ""])) truncated to 32 hex chars
    expect(entry.hash).toBe(specHash(message, context ?? ""));
    expect(entry.hash).toMatch(/^[0-9a-f]{32}$/);
  });

  it("uses the same hash as @generic-translation/core, and context changes it", () => {
    const [a, b] = result.entries.filter((e) => e.source === "Save");
    expect(a!.hash).toBe(hashSourceSync({ source: "Save", context: "button label" }));
    expect(a!.hash).not.toBe(b!.hash);
    expect(specHash("Save")).not.toBe(a!.hash);
  });

  it("reports file, line and column of the opening tag", () => {
    const first = result.entries[0]!;
    expect(first.file).toBe("shapes.tsx");
    expect(fixture("shapes.tsx").split("\n")[first.line - 1]!.slice(first.column - 1)).toMatch(/^<T>Hello, world!/);
  });
});

describe("import handling", () => {
  it("honors aliased imports", () => {
    const r = extractFromSource(
      `import { T as Trans, Var as V, Plural as P } from "@generic-translation/react";
       export const A = ({ n, who }) => <Trans>Hi <V name="who">{who}</V>: <P n={n} one="one" other="many" /></Trans>;`,
      "a.jsx",
    );
    expect(messages(r)).toEqual(["Hi {who}: {n, plural, one {one} other {many}}"]);
  });

  it.each(["@generic-translation/react/next", "@generic-translation/react/server", "@generic-translation/react"])("accepts the %s entry point", (mod) => {
    const r = extractFromSource(`import { T } from "${mod}";\nexport default () => <T>From entry</T>;`, "a.tsx");
    expect(messages(r)).toEqual(["From entry"]);
  });

  it("supports namespace imports", () => {
    const r = extractFromSource(
      `import * as L from "@generic-translation/react";
       export default function A({ x }) { const t = L.useGenericTranslation(); return <L.T>A <L.Var>{x}</L.Var> {"b"}</L.T>; }
       export function B() { const t = L.useGenericTranslation(); return t("ns call"); }`,
      "a.tsx",
    );
    expect(messages(r)).toEqual(["A {v0} b", "ns call"]);
  });

  it("supports require() destructuring", () => {
    const r = extractFromSource(`const { T: Tr, useGenericTranslation } = require("@generic-translation/react");\nmodule.exports = () => { const t = useGenericTranslation(); return [<Tr>Required</Tr>, t("cjs")]; };`, "a.js");
    expect(messages(r)).toEqual(["Required", "cjs"]);
  });

  it("ignores components called T that come from somewhere else", () => {
    const r = extractFromSource(`import { T } from "./typography";\nimport { useGenericTranslation } from "@generic-translation/react";\nexport default () => <T>{anything}</T>;`, "a.tsx");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics).toEqual([]);
  });

  it("ignores type-only imports and files that never mention Generic Translation", () => {
    expect(extractFromSource(`import type { T } from "@generic-translation/react";\nexport const a = <T>x</T>;`, "a.tsx").entries).toEqual([]);
    expect(extractFromSource(`export const a = <T>{x}</T>; t(dynamic);`, "a.tsx")).toEqual({ entries: [], diagnostics: [] });
  });

  it("parses plain .ts files (no JSX, angle-bracket casts allowed)", () => {
    const r = extractFromSource(
      `import { getGenericTranslation } from "@generic-translation/react/server";
       export async function title(x: unknown) { const t = await getGenericTranslation(); const n = <number>x; return t("Server title"); }`,
      "a.ts",
    );
    expect(messages(r)).toEqual(["Server title"]);
  });
});

describe("t() extraction", () => {
  const withT = (body: string) =>
    extractFromSource(`import { useGenericTranslation } from "@generic-translation/react";\nexport function C({ name, count }) {\n  const t = useGenericTranslation();\n${body}\n}`, "c.tsx");

  it("extracts string literals, template literals and concatenated literals", () => {
    const r = withT("  t('Hello {name}', { name });\n  t(`No substitutions`);\n  t('a ' + 'b');");
    expect(messages(r)).toEqual(["Hello {name}", "No substitutions", "a b"]);
    expect(r.entries.every((e) => e.kind === "t")).toBe(true);
    expect(r.entries[0]!.hash).toBe(specHash("Hello {name}"));
  });

  it("reads $context and $id from the values object", () => {
    const r = withT(`  t("Open", { $context: "verb", $id: "menu.open" });\n  t("Open");`);
    expect(r.entries[0]).toMatchObject({ source: "Open", context: "verb", id: "menu.open", hash: specHash("Open", "verb") });
    expect(r.entries[1]).toMatchObject({ source: "Open", hash: specHash("Open") });
    expect(r.entries[1]!.context).toBeUndefined();
  });

  it("keeps ICU plural/select messages intact", () => {
    const msg = "{count, plural, =0 {No items} one {# item} other {# items}} for <b>{name}</b>";
    const r = withT(`  return t(${JSON.stringify(msg)}, { count, name });`);
    expect(messages(r)).toEqual([msg]);
    expect(r.diagnostics).toEqual([]);
  });

  it("rejects dynamic first arguments with file:line:col", () => {
    const r = withT("  const key = 'x';\n  t(key);\n  t(`Hi ${name}`);\n  t('a' + name);");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics.map((d) => [d.code, d.severity, d.line, d.column])).toEqual([
      ["dynamic_t_argument", "error", 5, 5],
      ["dynamic_t_argument", "error", 6, 5],
      ["dynamic_t_argument", "error", 7, 5],
    ]);
    expect(r.diagnostics[0]!.file).toBe("c.tsx");
  });

  it("rejects a dynamic $context", () => {
    const r = withT("  t('Open', { $context: name });");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics[0]).toMatchObject({ code: "dynamic_context", severity: "error" });
  });

  it("reports invalid ICU", () => {
    const r = withT("  t('Hello {name');\n  t('{n, plural, one {x}}');");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics.map((d) => d.code)).toEqual(["invalid_icu", "invalid_icu"]);
    expect(r.diagnostics[0]).toMatchObject({ line: 4, column: 5 });
  });

  it("warns when a variable has no value", () => {
    const r = withT("  t('Hi {name}, {count, number}', { name });\n  t('Bye {name}');\n  t('ok {name}', { ...rest });");
    expect(r.entries).toHaveLength(3);
    expect(r.diagnostics.map((d) => [d.code, d.severity])).toEqual([
      ["missing_value", "warning"],
      ["missing_value", "warning"],
    ]);
    expect(r.diagnostics[0]!.message).toContain("{count}");
  });

  it("only treats identifiers bound to useGenericTranslation()/getGenericTranslation() as t", () => {
    const r = extractFromSource(
      `import { useGenericTranslation, getGenericTranslation } from "@generic-translation/react";
       const t = (x) => x;           // not Generic Translation
       t(dynamicValue);
       export function A() { const translate = useGenericTranslation(); return translate("renamed"); }
       export async function B() { const t = await getGenericTranslation(); return t("awaited"); }
       export function C(t) { return t(123); }  // parameter shadows
       export function D() { const t = useGenericTranslation(); return [1].map((t) => t(1)).concat(t("outer")); }`,
      "s.ts",
    );
    expect(messages(r)).toEqual(["renamed", "awaited", "outer"]);
    expect(r.diagnostics).toEqual([]);
  });

  it("finds t() calls inside <Var> children and props of a <T>", () => {
    const r = extractFromSource(
      `import { T, Var, useGenericTranslation } from "@generic-translation/react";
       export function A() { const t = useGenericTranslation(); return <T>Label: <Var>{t("inner")}</Var><input placeholder={t("placeholder")} /></T>; }`,
      "a.tsx",
    );
    expect(messages(r).sort()).toEqual(["Label: {v0}<0/>", "inner", "placeholder"].sort());
  });
});

describe("<T> errors and edge cases", () => {
  it("rejects non-literal children with a precise location", () => {
    const r = jsx(`<T>\n  Hello {user.name}!\n</T>`);
    expect(r.entries).toEqual([]);
    expect(r.diagnostics).toHaveLength(1);
    expect(r.diagnostics[0]).toMatchObject({ code: "non_literal_child", severity: "error", file: "x.tsx", line: 3, column: 10 });
    expect(r.diagnostics[0]!.message).toContain("{user.name}");
    expect(r.diagnostics[0]!.message).toContain("<Var>");
  });

  it("rejects dynamic children at any depth, conditionals, maps, numbers and spreads", () => {
    for (const body of [
      `<T>Hi <b>{name}</b></T>`,
      `<T>{ok ? "yes" : "no"}</T>`,
      `<T>{items.map((i) => <li>{i}</li>)}</T>`,
      `<T>Total: {5}</T>`,
      `<T>{...kids}</T>`,
      `<T><Plural n={n} one={label} other="many" /></T>`,
      `<T><Branch branch={b} a={x}>rest</Branch></T>`,
    ]) {
      const r = jsx(body);
      expect(r.entries, body).toEqual([]);
      expect(r.diagnostics.some((d) => d.severity === "error"), body).toBe(true);
    }
  });

  it("rejects dynamic context and dynamic variable names", () => {
    expect(jsx(`<T context={ctx}>Save</T>`).diagnostics[0]).toMatchObject({ code: "dynamic_context", severity: "error" });
    expect(jsx(`<T>Hi <Var name={n}>{x}</Var></T>`).diagnostics[0]).toMatchObject({ code: "dynamic_prop", severity: "error" });
    expect(jsx(`<T>Pay <Currency currency={cur}>{x}</Currency></T>`).diagnostics[0]).toMatchObject({ code: "dynamic_prop", severity: "error" });
  });

  it("a dynamic id is only a warning (id is not part of the hash)", () => {
    const r = jsx(`<T id={someId}>Save</T>`);
    expect(messages(r)).toEqual(["Save"]);
    expect(r.diagnostics[0]).toMatchObject({ code: "dynamic_prop", severity: "warning" });
  });

  it("allows anything inside <Var> and in props of ordinary elements", () => {
    const r = jsx(`<T>Hi <Var>{a ? b : c}</Var> <a href={url} onClick={() => go(1)} className={cx("a", b)}>link</a></T>`);
    expect(r.diagnostics).toEqual([]);
    expect(messages(r)).toEqual(["Hi {v0} <0>link</0>"]);
  });

  it("numbers tags depth-first and continues counters through plural/branch contents", () => {
    const r = jsx(
      `<T><i>a</i><Plural n={n} one={<><b>x</b><Var>{p}</Var></>} other={<><u>y</u><Var>{q}</Var></>} /><Branch branch={k} left={<s><Var>{r}</Var></s>}><em>z</em></Branch><i>end</i></T>`,
    );
    expect(messages(r)).toEqual([
      "<0>a</0>{n, plural, one {<1>x</1>{v0}} other {<2>y</2>{v1}}}{branch, select, left {<3>{v2}</3>} other {<4>z</4>}}<5>end</5>",
    ]);
  });

  it("emits plural branches in the fixed order regardless of prop order", () => {
    const r = jsx(`<T><Plural n={n} other="o" many="m" few="f" two="t" one="1" zero="z" /></T>`);
    expect(messages(r)).toEqual(["{n, plural, =0 {z} one {1} two {t} few {f} many {m} other {o}}"]);
  });

  it("<Branch> keeps key order, skips reserved props, and prefers children over `other`", () => {
    const r = jsx(`<T><Branch branch={v} name="kind" key="k" b="B" a="A" other="unused">fallback</Branch></T>`);
    expect(messages(r)).toEqual(["{kind, select, b {B} a {A} other {fallback}}"]);
  });

  it("treats a nested <T> as an element of the outer message", () => {
    const r = jsx(`<T>Outer <T>inner</T></T>`);
    expect(messages(r)).toEqual(["Outer <0>inner</0>"]);
    expect(r.diagnostics[0]).toMatchObject({ code: "nested_t", severity: "warning" });
  });

  it("extracts a <T> rendered inside a <Var> separately", () => {
    const r = jsx(`<T>Status: <Var>{done ? <T>Done</T> : <T>Pending</T>}</Var></T>`);
    expect(messages(r).sort()).toEqual(["Done", "Pending", "Status: {v0}"]);
  });

  it("warns about empty <T> and missing n/branch props", () => {
    expect(jsx(`<T>   \n  </T>`).diagnostics[0]).toMatchObject({ code: "empty_message", severity: "warning" });
    expect(jsx(`<T><Plural one="a" other="b" /></T>`).diagnostics[0]).toMatchObject({ code: "missing_prop" });
    expect(jsx(`<T><Branch a="x">y</Branch></T>`).diagnostics[0]).toMatchObject({ code: "missing_prop" });
  });

  it("reports syntax errors as parse_error with a location", () => {
    const r = extractFromSource(`import { T } from "@generic-translation/react";\nexport const a = <T>oops</B>;\n`, "bad.tsx");
    expect(r.entries).toEqual([]);
    expect(r.diagnostics[0]).toMatchObject({ code: "parse_error", severity: "error", file: "bad.tsx", line: 2 });
  });

  it("handles TypeScript syntax around JSX", () => {
    const r = extractFromSource(
      `import { T, Var } from "@generic-translation/react";
       type Props<TItem extends object> = { item: TItem; label?: string };
       export function Row<TItem extends object>({ item, label }: Props<TItem>): JSX.Element {
         const value = (item as any).name satisfies unknown;
         return <T context="row">Item <Var name="value">{value!}</Var></T>;
       }
       export enum Kind { A, B }
       export abstract class Base { abstract render(): unknown; private x?: number; }`,
      "row.tsx",
    );
    expect(r.diagnostics).toEqual([]);
    expect(r.entries[0]).toMatchObject({ source: "Item {value}", context: "row", hash: specHash("Item {value}", "row") });
  });
});
