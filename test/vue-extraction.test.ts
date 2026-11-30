import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { hashSourceSync } from "@generic-translation/core";
import { extractFromVue } from "../src/extract/vue.js";
import { extractProject } from "../src/extract/index.js";
import { specHash } from "./helpers/harness.js";

const dir = path.join(__dirname, "fixtures", "vue");
const read = (name: string) => fs.readFileSync(path.join(dir, name), "utf8");
const sfc = (template: string, script = "") => `<template>\n${template}\n</template>\n${script}`;
const one = (template: string) => {
  const r = extractFromVue(sfc(template), "C.vue");
  return { r, messages: r.entries.map((e) => e.source), errors: r.diagnostics.filter((d) => d.severity === "error").map((d) => d.code) };
};

describe("Vue SFC: script and template t()", () => {
  it("extracts t() from <script setup>, template interpolations, bindings and handlers, with .vue positions", () => {
    const code = read("Greeting.vue");
    const r = extractFromVue(code, "Greeting.vue");
    expect(r.diagnostics).toEqual([]);
    expect(r.entries.map((e) => [e.source, e.context ?? null])).toEqual([
      ["Welcome, {name}!", null],
      ["Saved", "toast"],
      ["Greeting card", null],
      ["You have {count, plural, one {# new message} other {# new messages}}.", null],
      ["Save your changes", null],
      ["Saved", "toast"],
      ["Save", null],
      ["Item", null],
    ]);
    const lines = code.split("\n");
    for (const e of r.entries) {
      expect(lines[e.line - 1]!.slice(e.column - 1)).toMatch(/^["'`]/);
      expect(e.hash).toBe(specHash(e.source, e.context ?? ""));
    }
  });

  it("supports the Options API (setup() returning t) and reports dynamic template arguments", () => {
    const r = extractFromVue(read("Options.vue"), "Options.vue");
    expect(r.entries.map((e) => e.source)).toEqual(["Options API text", "From setup()"]);
    expect(r.diagnostics.map((d) => [d.code, d.line])).toEqual([["dynamic_t_argument", 3]]);
  });

  it("ignores components that do not use Generic Translation", () => {
    expect(extractFromVue(read("Plain.vue"), "Plain.vue")).toEqual({ entries: [], diagnostics: [] });
  });

  it("reports template syntax errors", () => {
    const r = extractFromVue(`<template><T>Hello <b>x</T></template>`, "Bad.vue");
    expect(r.diagnostics.map((d) => d.code)).toEqual(["parse_error"]);
  });
});

describe("Vue SFC: <T> serialization (examples from the @generic-translation/vue README)", () => {
  const examples: [template: string, message: string, context?: string][] = [
    ["<T>Hello, world!</T>", "Hello, world!"],
    ["<T>\n  Hello <b>world</b>!\n</T>", "Hello <0>world</0>!"],
    [`<T>Read the <a href="/docs">docs</a> or <RouterLink to="/help">ask <em>us</em></RouterLink>.</T>`, "Read the <0>docs</0> or <1>ask <2>us</2></1>."],
    [`<T>Line one<br/>line two <img src="/x.png" alt=""/> <Icon name="star" /></T>`, "Line one<0/>line two <1/> <2/>"],
    ["<T><b>a</b> <i>b</i>\n<u>c</u></T>", "<0>a</0> <1>b</1><2>c</2>"],
    [`<T>\n  <a href="/x">\n    Docs\n  </a>\n</T>`, "<0> Docs </0>"],
    [`<T>Hello <Var name="user">{{ user.name }}</Var>!</T>`, "Hello {user}!"],
    [`<T><Var :value="a" /> and <Var :value="b" /></T>`, "{v0} and {v1}"],
    [
      `<T>Total: <Currency currency="EUR" :value="total" /> on <DateTime :value="date" /> for <Num name="qty" :value="qty" /> items</T>`,
      "Total: {v0, number, ::currency/EUR} on {v1, date, medium} for {qty, number} items",
    ],
    [`<T>Hi <strong><Var name="name" :value="name" /></strong>, see <a href="#"><em>this</em> link</a></T>`, "Hi <0>{name}</0>, see <1><2>this</2> link</1>"],
    [
      `<T>\n  <Plural :n="count">\n    <template #one>You have one message.</template>\n    <template #zero>No messages.</template>\n    You have <Num :value="count" /> messages.\n  </Plural>\n</T>`,
      "{n, plural, =0 {No messages.} one {You have one message.} other {You have {v0, number} messages.}}",
    ],
    [`<T><Plural :n="n" name="files" one="One file" other="Many files" /></T>`, "{files, plural, one {One file} other {Many files}}"],
    [
      `<T><Branch :branch="plan" pro="Thanks for going Pro!">\n  <template #free>Upgrade to <a href="/pro">Pro</a></template>\n  Choose a plan.\n</Branch></T>`,
      "{branch, select, pro {Thanks for going Pro!} free {Upgrade to <0>Pro</0>} other {Choose a plan.}}",
    ],
    [`<T context="button">Save</T>`, "Save", "button"],
    ["<T>Caf&eacute;&nbsp;open&#32;&#32;now</T>", "Café open now"],
    [`<T :context="'menu'">Open</T>`, "Open", "menu"],
    [`<T>Price: <Currency :value="p" /></T>`, "Price: {v0, number, ::currency/USD}"],
    [`<T><Branch :branch="b" 2="two" x="ex" 1="one"><template #y>why</template><template #0>zero</template></Branch></T>`, "{branch, select, 0 {zero} 1 {one} 2 {two} x {ex} y {why} other {}}"],
  ];
  it.each(examples)("%j", (template, message, context) => {
    const { r, messages, errors } = one(template);
    expect(errors).toEqual([]);
    expect(messages).toEqual([message]);
    expect(r.entries[0]!.context).toBe(context);
    expect(r.entries[0]!.kind).toBe("jsx");
    expect(r.entries[0]!.hash).toBe(hashSourceSync({ source: message, context }));
  });

  it("follows renamed imports from @generic-translation/vue", () => {
    const code = sfc(`<Trans>Hi <V name="who" :value="x" /></Trans>`, `<script setup>\nimport { T as Trans, Var as V } from "@generic-translation/vue";\n</script>`);
    expect(extractFromVue(code, "C.vue").entries.map((e) => e.source)).toEqual(["Hi {who}"]);
  });

  it("treats kebab-case and unknown tags as ordinary elements", () => {
    expect(one(`<T>On <date-time :value="d" /></T>`).messages).toEqual(["On <0/>"]);
  });

  const errors: [template: string, code: string][] = [
    ["<T>Hello {{ name }}</T>", "non_literal_child"],
    ["<T>Hello <!-- note --> there</T>", "unsupported_template"],
    [`<T>Hi <b v-if="x">there</b></T>`, "unsupported_template"],
    [`<T>Hi <b v-for="i in xs" :key="i">there</b></T>`, "unsupported_template"],
    [`<T>Hi <b key="a">there</b></T>`, "unsupported_template"],
    ["<T>Hi <slot /></T>", "unsupported_template"],
    ["<T>Hi <template>x</template></T>", "unsupported_template"],
    ["<T>Hi <pre>x</pre></T>", "unsupported_template"],
    ["<T>Hi <b v-pre>x</b></T>", "unsupported_template"],
    [`<T>Hi <Icon><template #x>y</template></Icon></T>`, "unsupported_template"],
    [`<T><Plural :n="n"><template #[k]>x</template>y</Plural></T>`, "unsupported_template"],
    [`<T><Plural v-bind="props" /></T>`, "dynamic_prop"],
    [`<T><Var :name="n" /></T>`, "dynamic_prop"],
    [`<T :context="ctx">Hi</T>`, "dynamic_context"],
    [`<T><Branch :branch="b" :pro="label">x</Branch></T>`, "dynamic_prop"],
  ];
  it.each(errors)("%j is an error", (template, code) => {
    const { messages, errors: found } = one(template);
    expect(messages).toEqual([]);
    expect(found).toEqual([code]);
  });

  it("extracts t() inside <T> attributes and Var content, and keeps line/column of <T>", () => {
    const code = sfc(`  <p>\n    <T>Hi <a :title="t('Link title')">x</a> <Var>{{ t('Inner') }}</Var></T>\n  </p>`, `<script setup>\nimport { useGenericTranslation } from "@generic-translation/vue";\nconst t = useGenericTranslation();\n</script>`);
    const r = extractFromVue(code, "C.vue");
    expect(r.diagnostics).toEqual([]);
    const t = r.entries.find((e) => e.kind === "jsx")!;
    expect(t.source).toBe("Hi <0>x</0> {v0}");
    expect([t.line, t.column]).toEqual([3, 5]);
    expect(r.entries.filter((e) => e.kind === "t").map((e) => e.source)).toEqual(["Link title", "Inner"]);
  });

  it("is used by extractProject for .vue globs", async () => {
    const result = await extractProject(dir, { src: ["**/*.vue"] });
    expect(result.filesScanned).toBe(4);
    expect(result.filesWithMessages).toBe(3);
    expect(result.unique.map((u) => u.source)).toContain("Welcome to <0>Generic Translation</0>, {name}!");
  });
});

/** The @generic-translation/vue package's normative fixtures, when the sibling package is checked out. */
const vueFixtures = path.resolve(__dirname, "../../vue/test/fixtures");
const serialization = path.join(vueFixtures, "serialization.json");
const serializationErrors = path.join(vueFixtures, "serialization-errors.json");

describe.skipIf(!fs.existsSync(serialization))("parity with @generic-translation/vue serialization fixtures", () => {
  const cases = fs.existsSync(serialization)
    ? (JSON.parse(fs.readFileSync(serialization, "utf8")) as { template: string; message: string; hash: string; context?: string }[])
    : [];
  it.each(cases.map((c, i) => [i, c.template, c] as const))("#%i %j", (_i, _template, c) => {
    const { r, errors } = one(c.template);
    expect(errors).toEqual([]);
    const jsx = r.entries.filter((e) => e.kind === "jsx");
    expect(jsx.map((e) => e.source)).toEqual([c.message]);
    expect(jsx[0]!.hash).toBe(c.hash);
    expect(jsx[0]!.context).toBe(c.context || undefined);
  });
});

describe.skipIf(!fs.existsSync(serializationErrors))("@generic-translation/vue serialization error fixtures", () => {
  const cases = fs.existsSync(serializationErrors) ? (JSON.parse(fs.readFileSync(serializationErrors, "utf8")) as { template: string; reason: string }[]) : [];
  it.each(cases.map((c, i) => [i, c.template, c.reason] as const))("#%i %j (%s)", (_i, template) => {
    const { r } = one(template);
    expect(r.entries.filter((e) => e.kind === "jsx")).toEqual([]);
    expect(r.diagnostics.some((d) => d.severity === "error")).toBe(true);
  });
});
