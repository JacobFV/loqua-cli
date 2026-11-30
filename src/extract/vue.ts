import { parseExpression } from "@babel/parser";
import { hashSourceSync, serializeJsx, validateMessage, type JsxNode } from "@generic-translation/core";
import {
  NodeTypes,
  parse,
  type AttributeNode,
  type DirectiveNode,
  type ElementNode,
  type RootNode,
  type SimpleExpressionNode,
  type TemplateChildNode,
} from "@vue/compiler-dom";
import { extractFromSource, mentionsGenericTranslation, type ExtractOptions, type FileExtraction } from "./source.js";
import type { Diagnostic, DiagnosticCode, ExtractedEntry } from "./types.js";

/**
 * Vue single-file components.
 *
 * - `<script>` / `<script setup>` blocks go through the regular JS/TS extractor (imports from `@generic-translation/vue`).
 * - Template expressions (`{{ t('…') }}`, `:title="t('…')"`, `@click="notify(t('…'))"`) are extracted as
 *   `t()` calls, where `t` is any top-level `<script setup>` binding of `useGenericTranslation()`, plus `t` when the
 *   component imports Generic Translation and the global `$t`.
 *
 * - `<T>` in the template is serialized following the normative "Serialization" section of the
 *   `@generic-translation/vue` README: Vue's own parser (default `whitespace: "condense"`) gives the text, children map
 *   to core's `JsxNode` tree, message roots are trimmed, and `serializeJsx` produces the message.
 *
 * Line and column numbers refer to the `.vue` file: each block is parsed with everything before it blanked
 * out (newlines kept), so Babel's positions are already correct.
 */

/** Cheap pre-check for `.vue` files: Generic Translation imports, the global `$t`, or a `<T>` component. */
export function vueMentionsGenericTranslation(code: string): boolean {
  return mentionsGenericTranslation(code) || code.includes("$t(") || /<T[\s>/]/.test(code);
}

const blank = (text: string) => text.replace(/[^\n]/g, " ");

const SCRIPT_EXT: Record<string, string> = { ts: "x.ts", tsx: "x.tsx", js: "x.js", jsx: "x.jsx", mts: "x.ts", cts: "x.ts" };

function attr(el: ElementNode, name: string): string | undefined {
  for (const prop of el.props) if (prop.type === NodeTypes.ATTRIBUTE && prop.name === name) return prop.value?.content ?? "";
  return undefined;
}

export function extractFromVue(code: string, file: string, options: ExtractOptions = {}): FileExtraction {
  const entries: FileExtraction["entries"] = [];
  const diagnostics: Diagnostic[] = [];
  if (!vueMentionsGenericTranslation(code)) return { entries, diagnostics };

  let root: RootNode;
  try {
    root = parse(code, {
      parseMode: "sfc",
      onError: (err) => {
        throw err;
      },
    });
  } catch (err) {
    const e = err as { message: string; loc?: { start: { line: number; column: number } } };
    diagnostics.push({ severity: "error", code: "parse_error", message: e.message, file, line: e.loc?.start.line ?? 1, column: e.loc?.start.column ?? 1 });
    return { entries, diagnostics };
  }

  const blocks = root.children.filter((n): n is ElementNode => n.type === NodeTypes.ELEMENT);
  const scripts = blocks.filter((b) => b.tag === "script");
  const template = blocks.find((b) => b.tag === "template");

  // ---- <script> blocks ---------------------------------------------------------------------
  const templateT = new Set<string>(["$t"]);
  const imports = new Map<string, string>();
  for (const script of scripts) {
    const content = script.children[0];
    if (!content || content.type !== NodeTypes.TEXT) continue;
    const lang = attr(script, "lang") ?? "js";
    const parseAs = SCRIPT_EXT[lang];
    if (!parseAs) continue;
    const padded = blank(code.slice(0, content.loc.start.offset)) + content.loc.source;
    const result = extractFromSource(padded, file, { ...options, parseAs });
    entries.push(...result.entries);
    diagnostics.push(...result.diagnostics);
    if (attr(script, "setup") !== undefined) for (const name of result.topLevelT ?? []) templateT.add(name);
    for (const [local, exported] of result.genericTranslationImports ?? []) imports.set(local, exported);
    // Options API / setup() returning `t`: the template sees whatever name the component exposes; `t` by convention.
    if (mentionsGenericTranslation(content.loc.source)) templateT.add("t");
  }

  // ---- <template> ---------------------------------------------------------------------------
  const lang = template ? attr(template, "lang") : undefined;
  if (template && (lang === undefined || lang === "html")) {
    const tags = new TemplateMessages(code, file, imports, entries, diagnostics);
    tags.visit(template.children);
    const assumeT = [...templateT];
    const expression = (exp: SimpleExpressionNode) => {
      if (exp.isStatic || !exp.content.trim()) return;
      const before = blank(code.slice(0, Math.max(0, exp.loc.start.offset - 1)));
      // As an expression first; event handlers may be statements (`a++; save()`).
      for (const candidate of [`${before}(${exp.loc.source})`, `${before} ${exp.loc.source}`]) {
        const result = extractFromSource(candidate, file, { ...options, parseAs: "x.ts", assumeT });
        if (result.diagnostics.some((d) => d.code === "parse_error")) continue;
        entries.push(...result.entries);
        diagnostics.push(...result.diagnostics);
        return;
      }
    };

    const visit = (nodes: TemplateChildNode[]) => {
      for (const node of nodes) {
        if (node.type === NodeTypes.INTERPOLATION) {
          if (node.content.type === NodeTypes.SIMPLE_EXPRESSION) expression(node.content);
        } else if (node.type === NodeTypes.ELEMENT) {
          for (const prop of node.props) {
            // v-for aliases and slot params are patterns, not expressions.
            if (prop.type !== NodeTypes.DIRECTIVE || prop.name === "for" || prop.name === "slot") continue;
            if (prop.exp?.type === NodeTypes.SIMPLE_EXPRESSION) expression(prop.exp);
            if (prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && !prop.arg.isStatic) expression(prop.arg);
          }
          visit(node.children);
        }
      }
    };
    visit(template.children);
  }

  entries.sort((a, b) => a.line - b.line || a.column - b.column);
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return { entries, diagnostics };
}

// ---- <T> in templates ----------------------------------------------------------------------------

const GENERIC_TRANSLATION_COMPONENTS = new Set(["T", "Var", "Num", "Currency", "DateTime", "Plural", "Branch"]);
const VAR_KINDS = { Var: "var", Num: "num", Currency: "currency", DateTime: "datetime" } as const;
const PLURAL_FORMS = ["zero", "one", "two", "few", "many"] as const;
const BRANCH_RESERVED = new Set(["branch", "name", "other", "key", "ref", "class", "style"]);
const STRUCTURAL = new Set(["if", "else-if", "else", "for"]);
const FORBIDDEN_TAGS = new Set(["slot", "Teleport", "teleport", "KeepAlive", "keep-alive", "Suspense", "suspense", "component", "pre", "textarea"]);
const WS = /^[ \t\n\r\f]+|[ \t\n\r\f]+$/g;
const ARRAY_INDEX = /^(0|[1-9][0-9]*)$/;

class Unsupported extends Error {
  constructor(
    readonly code: DiagnosticCode,
    message: string,
    readonly at: { line: number; column: number },
  ) {
    super(message);
  }
}

type Literal = { value: string } | { dynamic: true; at: SimpleExpressionNode | AttributeNode } | undefined;

/** Builds messages for `<T>` elements of one template; see the `@generic-translation/vue` README, "Serialization". */
class TemplateMessages {
  constructor(
    private code: string,
    private file: string,
    private imports: Map<string, string>,
    private entries: ExtractedEntry[],
    private diagnostics: Diagnostic[],
  ) {}

  /** `X` when the tag is the Generic Translation component `X` (PascalCase global, or a local import from @generic-translation/vue). */
  resolve(tag: string): string | undefined {
    if (GENERIC_TRANSLATION_COMPONENTS.has(tag)) return tag;
    const imported = this.imports.get(tag);
    return imported && GENERIC_TRANSLATION_COMPONENTS.has(imported) ? imported : undefined;
  }

  visit(nodes: TemplateChildNode[]): void {
    for (const node of nodes) {
      if (node.type !== NodeTypes.ELEMENT) continue;
      if (this.resolve(node.tag) === "T") this.handleT(node);
      else this.visit(node.children);
    }
  }

  private fail(code: DiagnosticCode, message: string, at: { loc: { start: { line: number; column: number } } }): never {
    throw new Unsupported(code, message, at.loc.start);
  }

  private report(severity: Diagnostic["severity"], code: DiagnosticCode, message: string, at: { line: number; column: number }): void {
    this.diagnostics.push({ severity, code, message, file: this.file, line: at.line, column: at.column });
  }

  private directives(el: ElementNode): DirectiveNode[] {
    return el.props.filter((p): p is DirectiveNode => p.type === NodeTypes.DIRECTIVE);
  }

  /** A static attribute, or `:name="'literal'"`; `{ dynamic }` for any other binding of that name. */
  private literal(el: ElementNode, name: string): Literal {
    for (const prop of el.props) {
      if (prop.type === NodeTypes.ATTRIBUTE && prop.name === name) return { value: prop.value?.content ?? "" };
      if (prop.type === NodeTypes.DIRECTIVE && prop.name === "bind" && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.isStatic && prop.arg.content === name) {
        const exp = prop.exp as SimpleExpressionNode | undefined;
        const value = exp ? this.stringLiteral(exp.content) : undefined;
        return value === undefined ? { dynamic: true, at: exp ?? (prop.arg as SimpleExpressionNode) } : { value };
      }
    }
    return undefined;
  }

  private stringLiteral(source: string): string | undefined {
    try {
      const node = parseExpression(source, { plugins: ["typescript"] });
      if (node.type === "StringLiteral") return node.value;
      if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0]?.value.cooked ?? undefined;
    } catch {
      /* not a literal */
    }
    return undefined;
  }

  /** A literal attribute value; reports and fails when the attribute is bound dynamically. */
  private literalOrFail(el: ElementNode, name: string, tag: string): string | undefined {
    const found = this.literal(el, name);
    if (!found) return undefined;
    if ("dynamic" in found) {
      this.fail(name === "context" ? "dynamic_context" : "dynamic_prop", `The \`${name}\` attribute of <${tag}> must be a literal string so it can be extracted at build time.`, found.at);
    }
    return found.value;
  }

  private checkElement(el: ElementNode): void {
    const startTag = this.code.slice(el.loc.start.offset, el.children[0]?.loc.start.offset ?? el.loc.end.offset);
    if (/\sv-pre(?=[\s>/=])/.test(startTag)) this.fail("unsupported_template", "`v-pre` inside <T> is not supported (different whitespace rules).", el);
    if (FORBIDDEN_TAGS.has(el.tag)) this.fail("unsupported_template", `<${el.tag}> inside <T> is not supported.`, el);
    if (el.tag === "template") this.fail("unsupported_template", "<template> inside <T> is only allowed as a named slot of <Plural> or <Branch>.", el);
    for (const prop of el.props) {
      if (prop.type === NodeTypes.ATTRIBUTE && prop.name === "key") this.fail("unsupported_template", "`key` inside <T> is not supported.", prop);
      if (prop.type !== NodeTypes.DIRECTIVE) continue;
      if (STRUCTURAL.has(prop.name)) this.fail("unsupported_template", `\`v-${prop.name}\` inside <T> is not supported: the message structure would depend on data.`, prop);
      if (prop.name === "bind" && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION && prop.arg.content === "key") {
        this.fail("unsupported_template", "`:key` inside <T> is not supported.", prop);
      }
    }
  }

  /** Map a children list to JsxNodes (no trimming). */
  private mapChildren(children: TemplateChildNode[]): JsxNode[] {
    const out: JsxNode[] = [];
    for (const child of children) {
      switch (child.type) {
        case NodeTypes.TEXT:
          out.push({ type: "text", value: child.content });
          break;
        case NodeTypes.COMMENT:
          this.fail("unsupported_template", "HTML comments inside <T> are not supported.", child);
          break;
        case NodeTypes.INTERPOLATION: {
          const source = child.loc.source.replace(/\s+/g, " ");
          this.fail(
            "non_literal_child",
            `Interpolation ${source.length > 40 ? source.slice(0, 37) + "..." : source} inside <T>. Wrap the value in <Var> (or <Num>, <Currency>, <DateTime>) so the message stays static.`,
            child,
          );
          break;
        }
        case NodeTypes.ELEMENT:
          out.push(this.mapElement(child));
          break;
        default:
          this.fail("unsupported_template", "Unsupported content inside <T>.", child as unknown as ElementNode);
      }
    }
    return out;
  }

  private mapElement(el: ElementNode): JsxNode {
    this.checkElement(el);
    const resolved = this.resolve(el.tag);
    if (resolved && resolved in VAR_KINDS) {
      const kind = VAR_KINDS[resolved as keyof typeof VAR_KINDS];
      const node: Extract<JsxNode, { type: "var" }> = { type: "var", kind };
      const name = this.literalOrFail(el, "name", resolved);
      if (name) node.name = name;
      if (kind === "currency") node.currency = this.literalOrFail(el, "currency", resolved) || "USD";
      return node;
    }
    if (resolved === "Plural" || resolved === "Branch") return this.mapSwitch(el, resolved);
    // Ordinary element (a nested <T> included).
    if (resolved === "T") {
      this.report("warning", "nested_t", "<T> nested inside another <T> is treated as a plain element of the outer message.", el.loc.start);
    }
    for (const child of el.children) {
      if (child.type === NodeTypes.ELEMENT && child.tag === "template" && this.directives(child).some((d) => d.name === "slot")) {
        this.fail("unsupported_template", "Named slots inside <T> are only supported on <Plural> and <Branch>.", child);
      }
    }
    for (const d of this.directives(el)) {
      if (d.name === "slot") this.fail("unsupported_template", "Named slots inside <T> are only supported on <Plural> and <Branch>.", d);
    }
    return { type: "element", children: this.mapChildren(el.children) };
  }

  /** Slots of a <Plural>/<Branch>: named `<template #k>` children, and the default slot. */
  private slots(el: ElementNode): { named: Map<string, TemplateChildNode[]>; order: string[]; fallback?: TemplateChildNode[] } {
    const named = new Map<string, TemplateChildNode[]>();
    const order: string[] = [];
    const rest: TemplateChildNode[] = [];
    for (const child of el.children) {
      const slot = child.type === NodeTypes.ELEMENT && child.tag === "template" ? this.directives(child).find((d) => d.name === "slot") : undefined;
      if (child.type !== NodeTypes.ELEMENT || !slot) {
        rest.push(child);
        continue;
      }
      for (const d of this.directives(child)) {
        if (STRUCTURAL.has(d.name)) this.fail("unsupported_template", `\`v-${d.name}\` on a slot template inside <T> is not supported.`, d);
      }
      const arg = slot.arg as SimpleExpressionNode | undefined;
      if (arg && !arg.isStatic) this.fail("unsupported_template", "Dynamic slot names inside <T> are not supported.", arg);
      const key = arg?.content ?? "default";
      named.set(key, child.children);
      order.push(key);
    }
    let fallback: TemplateChildNode[] | undefined = named.get("default");
    if (!fallback && rest.some((c) => !(c.type === NodeTypes.TEXT && c.content.replace(WS, "") === ""))) fallback = rest;
    return { named, order, fallback };
  }

  private root(children: TemplateChildNode[]): JsxNode[] {
    return trim(this.mapChildren(children));
  }

  private literalBranch(value: string): JsxNode[] {
    return value ? [{ type: "text", value }] : [];
  }

  private mapSwitch(el: ElementNode, kind: "Plural" | "Branch"): JsxNode {
    for (const d of this.directives(el)) {
      if (d.name === "bind" && !d.arg) this.fail("dynamic_prop", `\`v-bind="…"\` on <${kind}> cannot be extracted; write each branch as its own attribute or slot.`, d);
    }
    const { named, order, fallback } = this.slots(el);
    const name = this.literalOrFail(el, "name", kind);

    if (kind === "Plural") {
      const node: Extract<JsxNode, { type: "plural" }> = { type: "plural", branches: {} };
      if (name) node.name = name;
      for (const form of PLURAL_FORMS) {
        const slot = named.get(form);
        if (slot) node.branches[form] = this.root(slot);
        else {
          const value = this.literalOrFail(el, form, "Plural");
          if (value !== undefined) node.branches[form] = this.literalBranch(value);
        }
      }
      const otherSlot = named.get("other");
      const otherAttr = otherSlot ? undefined : this.literalOrFail(el, "other", "Plural");
      node.branches.other = otherSlot ? this.root(otherSlot) : otherAttr !== undefined ? this.literalBranch(otherAttr) : fallback ? this.root(fallback) : [];
      return node;
    }

    // Branch: literal attributes first, then named slots; each group in JS object key order.
    const byObjectOrder = (keys: string[]) => [
      ...keys.filter((k) => ARRAY_INDEX.test(k)).sort((a, b) => Number(a) - Number(b)),
      ...keys.filter((k) => !ARRAY_INDEX.test(k)),
    ];
    const attrKeys: string[] = [];
    for (const prop of el.props) {
      let key: string | undefined;
      if (prop.type === NodeTypes.ATTRIBUTE) key = prop.name;
      else if (prop.name === "bind" && prop.arg?.type === NodeTypes.SIMPLE_EXPRESSION) {
        if (!prop.arg.isStatic) this.fail("dynamic_prop", "Dynamic attribute names on <Branch> cannot be extracted.", prop.arg);
        key = prop.arg.content;
      }
      if (key === undefined || BRANCH_RESERVED.has(key) || attrKeys.includes(key)) continue;
      this.literalOrFail(el, key, "Branch"); // non-literal branch attributes are errors
      attrKeys.push(key);
    }
    const slotKeys = order.filter((k) => k !== "default" && k !== "other" && !attrKeys.includes(k));
    const node: Extract<JsxNode, { type: "branch" }> = { type: "branch", branches: {}, fallback: [] };
    if (name) node.name = name;
    for (const key of [...byObjectOrder(attrKeys), ...byObjectOrder(slotKeys)]) {
      if (/[\s{},'<>#]/.test(key) || !key) this.fail("dynamic_prop", `"${key}" is not a valid <Branch> key (no whitespace or any of {},'<>#).`, el);
      const slot = named.get(key);
      node.branches[key] = slot ? this.root(slot) : this.literalBranch(this.literalOrFail(el, key, "Branch") ?? "");
    }
    const otherSlot = named.get("other");
    const otherAttr = this.literalOrFail(el, "other", "Branch");
    node.fallback = fallback ? this.root(fallback) : otherSlot ? this.root(otherSlot) : otherAttr !== undefined ? this.literalBranch(otherAttr) : [];
    return node;
  }

  private handleT(el: ElementNode): void {
    let message: string;
    let context: string | undefined;
    let id: string | undefined;
    try {
      context = this.literalOrFail(el, "context", "T") || undefined;
      const idAttr = this.literal(el, "id");
      if (idAttr && "value" in idAttr) id = idAttr.value || undefined;
      else if (idAttr) this.report("warning", "dynamic_prop", "The `id` attribute of <T> should be a literal string; it was ignored during extraction.", idAttr.at.loc.start);
      const nodes = this.root(el.children);
      if (nodes.length === 0) {
        this.report("warning", "empty_message", "<T> has no translatable content.", el.loc.start);
        return;
      }
      message = serializeJsx(nodes).message;
    } catch (err) {
      if (err instanceof Unsupported) this.report("error", err.code, err.message, err.at);
      else this.report("error", "invalid_icu", `Could not serialize <T> content: ${(err as Error).message}`, el.loc.start);
      return;
    }
    const check = validateMessage(message);
    if (!check.valid) {
      this.report("error", "invalid_icu", `Invalid ICU message ${JSON.stringify(message)}: ${check.error ?? "syntax error"}`, el.loc.start);
      return;
    }
    const entry: ExtractedEntry = {
      kind: "jsx",
      source: message,
      dataFormat: "ICU",
      hash: hashSourceSync({ source: message, context, dataFormat: "ICU" }),
      file: this.file,
      line: el.loc.start.line,
      column: el.loc.start.column,
    };
    if (context) entry.context = context;
    if (id) entry.id = id;
    this.entries.push(entry);
  }
}

/** Message-root trimming: merge adjacent text, trim the outer edges, drop empty text. */
function trim(nodes: JsxNode[]): JsxNode[] {
  const merged: JsxNode[] = [];
  for (const node of nodes) {
    const last = merged[merged.length - 1];
    if (node.type === "text" && last?.type === "text") merged[merged.length - 1] = { type: "text", value: last.value + node.value };
    else merged.push(node);
  }
  const first = merged[0];
  if (first?.type === "text") merged[0] = { type: "text", value: first.value.replace(/^[ \t\n\r\f]+/, "") };
  const lastIndex = merged.length - 1;
  const last = merged[lastIndex];
  if (last?.type === "text") merged[lastIndex] = { type: "text", value: last.value.replace(/[ \t\n\r\f]+$/, "") };
  return merged.filter((n) => !(n.type === "text" && n.value === ""));
}
