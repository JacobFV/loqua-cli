import { parse, type ParserPlugin } from "@babel/parser";
import {
  cleanJsxText,
  extractVariables,
  hashSourceSync,
  serializeJsx,
  validateMessage,
  type JsxNode,
} from "@generic-translation/core";
import type { Diagnostic, DiagnosticCode, ExtractedEntry } from "./types.js";

/**
 * Modules whose exports are recognized. `@generic-translation/react-native` and `@generic-translation/tanstack-start` re-export the
 * React surface; `@generic-translation/vue` has the same `<T>` / `useGenericTranslation` names; `@generic-translation/node` adds `msg()`,
 * `withRequestLocale` and the `req.t(...)` set by its framework middleware.
 */
const GENERIC_TRANSLATION_MODULE = /^@generic-translation\/(react|react-native|tanstack-start|vue|node)(\/.*)?$/;
const NODE_MODULE = /^@generic-translation\/node(\/.*)?$/;
const GENERIC_TRANSLATION_MENTION = /@generic-translation\/(react|react-native|tanstack-start|vue|node)\b/;

const VAR_KINDS = { Var: "var", Num: "num", Currency: "currency", DateTime: "datetime" } as const;
const PLURAL_FORMS = ["zero", "one", "two", "few", "many", "other"] as const;
const BRANCH_RESERVED = new Set(["branch", "name", "children", "other", "key", "ref"]);
const T_HOOKS = new Set(["useGenericTranslation", "getGenericTranslation"]);
const D_HOOKS = new Set(["useDictionary", "getDictionary"]);

// Babel AST nodes are handled structurally; a loose shape keeps this file independent of @babel/types versions.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Node = any;

/** "t": a translate function; "d": a dictionary function; "m": a `msg()` descriptor. */
type Binding = "t" | "d" | "m" | null;

class Scope {
  private names = new Map<string, Binding>();
  constructor(private parent?: Scope) {}
  declare(name: string, binding: Binding): void {
    this.names.set(name, binding);
  }
  /** Names declared directly in this scope with the given binding. */
  namesOf(binding: Binding): string[] {
    return [...this.names].filter(([, b]) => b === binding).map(([name]) => name);
  }
  lookup(name: string): Binding {
    if (this.names.has(name)) return this.names.get(name) ?? null;
    return this.parent ? this.parent.lookup(name) : null;
  }
}

export interface ExtractOptions {
  /** Known dictionary ids; when given, `d("id")` calls are checked against it. */
  dictionaryIds?: ReadonlySet<string>;
  /** Parse as if the file had this name (selects TS/JSX plugins); diagnostics still use `file`. */
  parseAs?: string;
  /**
   * Treat these identifiers as translate functions at the top level even without an import, and skip the
   * import check. Used for Vue templates, where `t` comes from `<script setup>` or the global `$t`.
   */
  assumeT?: readonly string[];
}

export interface FileExtraction {
  entries: ExtractedEntry[];
  diagnostics: Diagnostic[];
  /** Top-level names bound to a translate function (`const t = useGenericTranslation()`), e.g. for Vue templates. */
  topLevelT?: string[];
  /** Local name -> exported name for named imports from Generic Translation modules (`Var as V` -> `V: "Var"`). */
  genericTranslationImports?: Map<string, string>;
}

function pluginsFor(file: string): ParserPlugin[] {
  const lower = file.toLowerCase();
  const plugins: ParserPlugin[] = ["decorators-legacy"];
  if (/\.(ts|mts|cts)$/.test(lower)) plugins.push("typescript");
  else if (lower.endsWith(".tsx")) plugins.push("typescript", "jsx");
  else plugins.push("jsx");
  return plugins;
}

/** Cheap pre-check so files that never import GenericTranslation are not parsed at all. */
export function mentionsGenericTranslation(code: string): boolean {
  return GENERIC_TRANSLATION_MENTION.test(code);
}

/**
 * Statically extract every `<T>`, `t()` and (for linting) `d()` usage from one source file.
 * Messages are produced with core's `serializeJsx`/`cleanJsxText`, so hashes match the React runtime.
 */
export function extractFromSource(code: string, file: string, options: ExtractOptions = {}): FileExtraction {
  const entries: ExtractedEntry[] = [];
  const diagnostics: Diagnostic[] = [];
  const assumed = options.assumeT ?? [];
  if (assumed.length === 0 && !mentionsGenericTranslation(code)) return { entries, diagnostics };

  const report = (severity: Diagnostic["severity"], code: DiagnosticCode, message: string, node: Node) => {
    const start = node?.loc?.start ?? { line: 1, column: 0 };
    diagnostics.push({ severity, code, message, file, line: start.line, column: start.column + 1 });
  };

  let ast: Node;
  try {
    ast = parse(code, {
      sourceType: "module",
      sourceFilename: file,
      allowReturnOutsideFunction: true,
      allowImportExportEverywhere: true,
      allowAwaitOutsideFunction: true,
      plugins: pluginsFor(options.parseAs ?? file),
    });
  } catch (err) {
    const e = err as { message: string; loc?: { line: number; column: number } };
    diagnostics.push({
      severity: "error",
      code: "parse_error",
      message: e.message.replace(/\s*\(\d+:\d+\)$/, ""),
      file,
      line: e.loc?.line ?? 1,
      column: (e.loc?.column ?? 0) + 1,
    });
    return { entries, diagnostics };
  }

  // ---- imports -------------------------------------------------------------------------------
  /** local name -> exported Generic Translation name (`Trans` -> `T`). */
  const imported = new Map<string, string>();
  /** `import * as L from "@generic-translation/react"` */
  const namespaces = new Set<string>();
  /** local names of React's Fragment, and of React namespaces/default imports. */
  const fragmentNames = new Set<string>();
  const reactNamespaces = new Set<string>();
  /** Any import from `@generic-translation/node` (type-only included) enables `req.t("…")` extraction. */
  let usesNode = false;

  const collectImports = (node: Node): void => {
    if (node.type === "ImportDeclaration" && NODE_MODULE.test(node.source.value as string)) usesNode = true;
    if (node.type === "ImportDeclaration" && node.importKind !== "type") {
      const from = node.source.value as string;
      for (const spec of node.specifiers as Node[]) {
        if (GENERIC_TRANSLATION_MODULE.test(from)) {
          if (spec.type === "ImportSpecifier" && spec.importKind !== "type") {
            const name = spec.imported.type === "StringLiteral" ? spec.imported.value : spec.imported.name;
            imported.set(spec.local.name, name);
          } else if (spec.type === "ImportNamespaceSpecifier" || spec.type === "ImportDefaultSpecifier") {
            namespaces.add(spec.local.name);
          }
        } else if (from === "react") {
          if (spec.type === "ImportSpecifier") {
            const name = spec.imported.type === "StringLiteral" ? spec.imported.value : spec.imported.name;
            if (name === "Fragment") fragmentNames.add(spec.local.name);
          } else reactNamespaces.add(spec.local.name);
        }
      }
    } else if (node.type === "VariableDeclaration") {
      // const { T, useGenericTranslation: useL } = require("@generic-translation/react")
      for (const decl of node.declarations as Node[]) {
        const init = decl.init;
        if (
          init?.type === "CallExpression" &&
          init.callee.type === "Identifier" &&
          init.callee.name === "require" &&
          init.arguments[0]?.type === "StringLiteral" &&
          GENERIC_TRANSLATION_MODULE.test(init.arguments[0].value)
        ) {
          if (NODE_MODULE.test(init.arguments[0].value)) usesNode = true;
          if (decl.id.type === "Identifier") namespaces.add(decl.id.name);
          else if (decl.id.type === "ObjectPattern") {
            for (const prop of decl.id.properties as Node[]) {
              if (prop.type === "ObjectProperty" && prop.key.type === "Identifier" && prop.value.type === "Identifier") {
                imported.set(prop.value.name, prop.key.name);
              }
            }
          }
        }
      }
    }
  };
  for (const stmt of ast.program.body as Node[]) collectImports(stmt);
  if (imported.size === 0 && namespaces.size === 0 && !usesNode && assumed.length === 0) return { entries, diagnostics, genericTranslationImports: imported };

  // ---- name resolution -----------------------------------------------------------------------
  /** Resolve a JSX tag name to a Generic Translation export name, "Fragment", or undefined for anything else. */
  const resolveJsxName = (name: Node): string | undefined => {
    if (name.type === "JSXIdentifier") {
      if (fragmentNames.has(name.name)) return "Fragment";
      return imported.get(name.name);
    }
    if (name.type === "JSXMemberExpression" && name.object.type === "JSXIdentifier") {
      if (namespaces.has(name.object.name)) return name.property.name;
      if (reactNamespaces.has(name.object.name) && name.property.name === "Fragment") return "Fragment";
    }
    return undefined;
  };

  const resolveCallee = (callee: Node): string | undefined => {
    if (callee.type === "Identifier") return imported.get(callee.name);
    if (
      (callee.type === "MemberExpression" || callee.type === "OptionalMemberExpression") &&
      !callee.computed &&
      callee.object.type === "Identifier" &&
      namespaces.has(callee.object.name) &&
      callee.property.type === "Identifier"
    ) {
      return callee.property.name;
    }
    return undefined;
  };

  const unwrap = (node: Node): Node => {
    let current = node;
    while (
      current &&
      (current.type === "AwaitExpression" ||
        current.type === "TSAsExpression" ||
        current.type === "TSSatisfiesExpression" ||
        current.type === "TSNonNullExpression" ||
        current.type === "TypeCastExpression" ||
        current.type === "ParenthesizedExpression")
    ) {
      current = current.argument ?? current.expression;
    }
    return current;
  };

  /** `useGenericTranslation()` / `await getGenericTranslation()` -> "t"; `useDictionary()` / `await getDictionary()` -> "d". */
  const classifyInit = (init: Node): Binding => {
    const node = unwrap(init);
    if (node?.type !== "CallExpression") return null;
    const name = resolveCallee(node.callee);
    if (!name) return null;
    if (T_HOOKS.has(name)) return "t";
    if (D_HOOKS.has(name)) return "d";
    if (name === "msg") return "m";
    return null;
  };

  /** Value of a compile-time constant string, or undefined. */
  const staticString = (input: Node): string | undefined => {
    const node = unwrap(input);
    if (!node) return undefined;
    if (node.type === "StringLiteral") return node.value;
    if (node.type === "TemplateLiteral" && node.expressions.length === 0) return node.quasis[0].value.cooked ?? undefined;
    if (node.type === "BinaryExpression" && node.operator === "+") {
      const left = staticString(node.left);
      const right = staticString(node.right);
      return left !== undefined && right !== undefined ? left + right : undefined;
    }
    return undefined;
  };

  // ---- entries -------------------------------------------------------------------------------
  const addEntry = (kind: ExtractedEntry["kind"], source: string, node: Node, meta: { context?: string; id?: string }): void => {
    const check = validateMessage(source);
    if (!check.valid) {
      report("error", "invalid_icu", `Invalid ICU message ${JSON.stringify(source)}: ${check.error ?? "syntax error"}`, node);
      return;
    }
    const start = node.loc.start;
    const entry: ExtractedEntry = {
      kind,
      source,
      dataFormat: "ICU",
      hash: hashSourceSync({ source, context: meta.context, dataFormat: "ICU" }),
      file,
      line: start.line,
      column: start.column + 1,
    };
    if (meta.context) entry.context = meta.context;
    if (meta.id) entry.id = meta.id;
    entries.push(entry);
  };

  // ---- JSX -> JsxNode ------------------------------------------------------------------------
  /** `<T>` elements that appear as content of another `<T>`; they are part of the outer message. */
  const consumed = new WeakSet<object>();

  const attrName = (attr: Node): string => (attr.name.type === "JSXNamespacedName" ? `${attr.name.namespace.name}:${attr.name.name.name}` : attr.name.name);

  const findAttr = (el: Node, name: string): Node | undefined =>
    (el.openingElement.attributes as Node[]).find((a) => a.type === "JSXAttribute" && attrName(a) === name);

  /** `prop={undefined}` is the same as leaving the prop out at runtime. */
  const isUndefinedAttr = (attr: Node): boolean => {
    if (attr.value?.type !== "JSXExpressionContainer") return false;
    const expr = unwrap(attr.value.expression);
    return (expr.type === "Identifier" && expr.name === "undefined") || (expr.type === "UnaryExpression" && expr.operator === "void");
  };

  /** Whether React would see `props.children` at all (whitespace-only text and comment-only expressions vanish). */
  const hasRuntimeChildren = (el: Node): boolean =>
    (el.children as Node[]).some((child) => {
      if (child.type === "JSXText") return cleanJsxText(child.value) !== "";
      if (child.type === "JSXExpressionContainer") return child.expression.type !== "JSXEmptyExpression";
      return true;
    });

  /** Read a string-valued prop. Returns undefined when absent; reports when it is not a literal. */
  const stringAttr = (el: Node, name: string, tag: string, severity: "error" | "warning" = "error"): string | undefined => {
    const attr = findAttr(el, name);
    if (!attr) return undefined;
    const value = attr.value;
    let result: string | undefined;
    if (value?.type === "StringLiteral") result = value.value;
    else if (value?.type === "JSXExpressionContainer") result = staticString(value.expression);
    if (result === undefined) {
      report(
        severity,
        name === "context" ? "dynamic_context" : "dynamic_prop",
        `The \`${name}\` prop of <${tag}> must be a string literal so it can be extracted at build time.`,
        value ?? attr,
      );
    }
    return result;
  };

  const convertExpression = (expr: Node, out: JsxNode[], where: string): void => {
    const node = unwrap(expr);
    if (node.type === "JSXEmptyExpression") return;
    const text = staticString(node);
    if (text !== undefined) {
      if (text) out.push({ type: "text", value: text });
      return;
    }
    // React renders nothing for these.
    if (node.type === "NullLiteral" || node.type === "BooleanLiteral" || (node.type === "Identifier" && node.name === "undefined")) return;
    if (node.type === "JSXElement") return convertElement(node, out);
    if (node.type === "JSXFragment") return convertChildren(node.children, out);
    const snippet = code.slice(node.start, node.end).replace(/\s+/g, " ");
    report(
      "error",
      "non_literal_child",
      `Dynamic expression {${snippet.length > 40 ? snippet.slice(0, 37) + "..." : snippet}} ${where}. Wrap it in <Var> (or <Num>, <Currency>, <DateTime>) so the message stays static.`,
      node,
    );
  };

  const convertChildren = (children: Node[], out: JsxNode[]): void => {
    for (const child of children) {
      switch (child.type) {
        case "JSXText": {
          const value = cleanJsxText(child.value);
          if (value) out.push({ type: "text", value });
          break;
        }
        case "JSXExpressionContainer":
          convertExpression(child.expression, out, "inside <T>");
          break;
        case "JSXSpreadChild":
          report("error", "non_literal_child", "Spread children are not allowed inside <T>.", child);
          break;
        case "JSXElement":
          convertElement(child, out);
          break;
        case "JSXFragment":
          convertChildren(child.children, out);
          break;
      }
    }
  };

  /** Content passed through a prop such as `one="…"` or `other={<>…</>}`. */
  const convertAttrValue = (attr: Node, tag: string): JsxNode[] => {
    const out: JsxNode[] = [];
    const value = attr.value;
    if (!value) {
      report("error", "dynamic_prop", `The \`${attrName(attr)}\` prop of <${tag}> needs a value.`, attr);
    } else if (value.type === "StringLiteral") {
      if (value.value) out.push({ type: "text", value: value.value });
    } else if (value.type === "JSXExpressionContainer") {
      convertExpression(value.expression, out, `in the \`${attrName(attr)}\` prop of <${tag}>`);
    } else if (value.type === "JSXElement") {
      convertElement(value, out);
    } else if (value.type === "JSXFragment") {
      convertChildren(value.children, out);
    }
    return out;
  };

  const convertElement = (el: Node, out: JsxNode[]): void => {
    const resolved = resolveJsxName(el.openingElement.name);
    const attrs = el.openingElement.attributes as Node[];

    if (resolved === "Fragment") {
      // Keyed fragments are real elements at runtime; plain ones are transparent.
      if (findAttr(el, "key")) {
        const children: JsxNode[] = [];
        convertChildren(el.children, children);
        out.push({ type: "element", children });
      } else convertChildren(el.children, out);
      return;
    }

    if (resolved && resolved in VAR_KINDS) {
      const kind = VAR_KINDS[resolved as keyof typeof VAR_KINDS];
      const node: Extract<JsxNode, { type: "var" }> = { type: "var", kind };
      const name = stringAttr(el, "name", resolved);
      if (name) node.name = name;
      if (kind === "currency") {
        const currency = stringAttr(el, "currency", resolved);
        if (currency) node.currency = currency;
        else if (!findAttr(el, "currency")) {
          report("warning", "missing_prop", "<Currency> inside <T> should have a literal `currency` prop (e.g. currency=\"USD\").", el.openingElement);
        }
      }
      out.push(node);
      return;
    }

    if (resolved === "Plural") {
      const node: Extract<JsxNode, { type: "plural" }> = { type: "plural", branches: {} };
      const name = stringAttr(el, "name", "Plural");
      if (name) node.name = name;
      if (!findAttr(el, "n")) report("warning", "missing_prop", "<Plural> needs an `n` prop with the count.", el.openingElement);
      // Branch contents are converted in the fixed emission order so auto-numbering matches the serializer.
      for (const form of PLURAL_FORMS) {
        const found = findAttr(el, form);
        const attr = found && !isUndefinedAttr(found) ? found : undefined;
        if (attr) node.branches[form] = convertAttrValue(attr, "Plural");
        else if (form === "other") {
          const children: JsxNode[] = [];
          convertChildren(el.children, children);
          node.branches.other = children;
        }
      }
      out.push(node);
      return;
    }

    if (resolved === "Branch") {
      const node: Extract<JsxNode, { type: "branch" }> = { type: "branch", branches: {}, fallback: [] };
      const name = stringAttr(el, "name", "Branch");
      if (name) node.name = name;
      if (!findAttr(el, "branch")) report("warning", "missing_prop", "<Branch> needs a `branch` prop with the value to switch on.", el.openingElement);
      for (const attr of attrs) {
        if (attr.type !== "JSXAttribute") {
          report("error", "dynamic_prop", "Spread props on <Branch> cannot be extracted; list each branch as its own prop.", attr);
          continue;
        }
        const key = attrName(attr);
        if (BRANCH_RESERVED.has(key) || isUndefinedAttr(attr)) continue;
        node.branches[key] = convertAttrValue(attr, "Branch");
      }
      // The fallback is the children; an `other` prop is used only when there are none.
      const other = findAttr(el, "other");
      if (hasRuntimeChildren(el) || !other || isUndefinedAttr(other)) convertChildren(el.children, node.fallback);
      else node.fallback = convertAttrValue(other, "Branch");
      out.push(node);
      return;
    }

    if (resolved === "T") {
      consumed.add(el);
      report("warning", "nested_t", "<T> nested inside another <T> is treated as a plain element of the outer message.", el.openingElement);
    }

    const children: JsxNode[] = [];
    convertChildren(el.children, children);
    out.push({ type: "element", children });
  };

  const handleTElement = (el: Node): void => {
    const before = diagnostics.length;
    const context = stringAttr(el, "context", "T");
    const id = stringAttr(el, "id", "T", "warning");
    const nodes: JsxNode[] = [];
    convertChildren(el.children, nodes);
    if (diagnostics.slice(before).some((d) => d.severity === "error")) return;
    if (nodes.length === 0) {
      report("warning", "empty_message", "<T> has no translatable content.", el.openingElement);
      return;
    }
    let message: string;
    try {
      message = serializeJsx(nodes).message;
    } catch (err) {
      report("error", "invalid_icu", `Could not serialize <T> content: ${(err as Error).message}`, el.openingElement);
      return;
    }
    addEntry("jsx", message, el.openingElement, { context, id });
  };

  const handleTCall = (call: Node, scope: Scope): void => {
    const [first, second] = call.arguments as Node[];
    if (!first) {
      report("error", "dynamic_t_argument", "t() needs a message as its first argument.", call);
      return;
    }
    const source = staticString(first);
    if (source === undefined) {
      // `t(DESCRIPTOR)`: a msg() descriptor, extracted where msg() is called.
      const arg = unwrap(first);
      if (arg.type === "Identifier" && scope.lookup(arg.name) === "m") return;
      // In @generic-translation/node code a descriptor may also be imported or live on an object (`MESSAGES.subject`).
      if (usesNode && (arg.type === "Identifier" || arg.type === "MemberExpression")) return;
      report(
        "error",
        "dynamic_t_argument",
        "The first argument of t() must be a string literal (or a template literal without substitutions). Pass dynamic values as ICU variables: t(\"Hello {name}\", { name }).",
        first,
      );
      return;
    }
    let context: string | undefined;
    let id: string | undefined;
    let providedKeys: Set<string> | undefined;
    const values = second ? unwrap(second) : undefined;
    if (values?.type === "ObjectExpression") {
      providedKeys = new Set();
      for (const prop of values.properties as Node[]) {
        if (prop.type !== "ObjectProperty" && prop.type !== "ObjectMethod") {
          providedKeys = undefined; // spread: values unknown
          continue;
        }
        const key = prop.computed ? undefined : prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "StringLiteral" ? prop.key.value : undefined;
        if (key === undefined) {
          providedKeys = undefined;
          continue;
        }
        providedKeys?.add(key);
        if (key === "$context" || key === "$id") {
          const value = prop.type === "ObjectProperty" ? staticString(prop.value) : undefined;
          if (value === undefined) {
            if (key === "$context") {
              report("error", "dynamic_context", "`$context` must be a string literal because it is part of the message hash.", prop.value ?? prop);
              return;
            }
            report("warning", "dynamic_prop", "`$id` should be a string literal; it was ignored during extraction.", prop.value ?? prop);
          } else if (key === "$context") context = value;
          else id = value;
        }
      }
    }
    const before = entries.length;
    addEntry("t", source, first, { context, id });
    if (entries.length > before && providedKeys) {
      let needed: { name: string }[] = [];
      try {
        needed = extractVariables(source);
      } catch {
        /* validated above */
      }
      const missing = [...new Set(needed.map((v) => v.name))].filter((name) => !providedKeys!.has(name));
      if (missing.length > 0) {
        report("warning", "missing_value", `t() message uses ${missing.map((m) => `{${m}}`).join(", ")} but no such value is passed.`, second);
      }
    } else if (entries.length > before && !second) {
      let needed: { name: string }[] = [];
      try {
        needed = extractVariables(source);
      } catch {
        /* validated above */
      }
      if (needed.length > 0) {
        report("warning", "missing_value", `t() message uses ${[...new Set(needed.map((v) => `{${v.name}}`))].join(", ")} but no values are passed.`, call);
      }
    }
  };

  /** `msg("…", { context, id })` from @generic-translation/node: a message declared at module scope. */
  const handleMsgCall = (call: Node): void => {
    const [first, second] = call.arguments as Node[];
    const source = first ? staticString(first) : undefined;
    if (source === undefined) {
      report("error", "dynamic_t_argument", "The first argument of msg() must be a string literal so it can be extracted at build time.", first ?? call);
      return;
    }
    let context: string | undefined;
    let id: string | undefined;
    const opts = second ? unwrap(second) : undefined;
    if (opts?.type === "ObjectExpression") {
      for (const prop of opts.properties as Node[]) {
        if (prop.type !== "ObjectProperty" || prop.computed) continue;
        const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "StringLiteral" ? prop.key.value : undefined;
        if (key !== "context" && key !== "id") continue;
        const value = staticString(prop.value);
        if (value === undefined) {
          if (key === "context") {
            report("error", "dynamic_context", "The `context` option of msg() must be a string literal because it is part of the message hash.", prop.value);
            return;
          }
          report("warning", "dynamic_prop", "The `id` option of msg() should be a string literal; it was ignored during extraction.", prop.value);
        } else if (key === "context") context = value;
        else id = value;
      }
    } else if (opts && !(opts.type === "Identifier" && opts.name === "undefined")) {
      report("error", "dynamic_context", "The options of msg() must be an object literal ({ context, id }) so the hash can be computed at build time.", opts);
      return;
    }
    addEntry("msg", source, first, { context, id });
  };

  const handleDCall = (call: Node): void => {
    const first = (call.arguments as Node[])[0];
    if (!first || !options.dictionaryIds) return;
    const id = staticString(first);
    if (id === undefined) return; // dynamic ids are allowed for dictionaries
    if (!options.dictionaryIds.has(id)) {
      report("warning", "unknown_dictionary_id", `Dictionary id "${id}" does not exist in the dictionary file.`, first);
    }
  };

  // ---- walk ----------------------------------------------------------------------------------
  const declarePattern = (pattern: Node, scope: Scope): void => {
    if (!pattern) return;
    switch (pattern.type) {
      case "Identifier":
        scope.declare(pattern.name, null);
        break;
      case "ObjectPattern":
        for (const prop of pattern.properties as Node[]) declarePattern(prop.type === "RestElement" ? prop.argument : prop.value, scope);
        break;
      case "ArrayPattern":
        for (const element of pattern.elements as Node[]) declarePattern(element, scope);
        break;
      case "AssignmentPattern":
        declarePattern(pattern.left, scope);
        break;
      case "RestElement":
        declarePattern(pattern.argument, scope);
        break;
      case "TSParameterProperty":
        declarePattern(pattern.parameter, scope);
        break;
    }
  };

  const declareStatement = (input: Node, scope: Scope): void => {
    let stmt = input;
    if ((stmt.type === "ExportNamedDeclaration" || stmt.type === "ExportDefaultDeclaration") && stmt.declaration) stmt = stmt.declaration;
    if (stmt.type === "VariableDeclaration") {
      for (const decl of stmt.declarations as Node[]) {
        if (decl.id.type === "Identifier") scope.declare(decl.id.name, decl.init ? classifyInit(decl.init) : null);
        else {
          declarePattern(decl.id, scope);
          // const { t } = req   (@generic-translation/node middleware puts `t` on the request)
          const init = decl.init ? unwrap(decl.init) : undefined;
          if (usesNode && decl.id.type === "ObjectPattern" && init && (init.type === "Identifier" || isMember(init))) {
            for (const prop of decl.id.properties as Node[]) {
              if (prop.type === "ObjectProperty" && !prop.computed && prop.key.type === "Identifier" && prop.key.name === "t" && prop.value.type === "Identifier") {
                scope.declare(prop.value.name, "t");
              }
            }
          }
        }
      }
    } else if ((stmt.type === "FunctionDeclaration" || stmt.type === "ClassDeclaration") && stmt.id) {
      scope.declare(stmt.id.name, null);
    }
  };

  const tParamFunctions = new WeakSet<object>();

  const isMember = (node: Node): boolean =>
    (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") && !node.computed && node.property.type === "Identifier";

  /** `req.t` / `request.t` / `this.req.t`, or Hono's `c.get("t")`. */
  const isRequestT = (callee: Node, scope: Scope): boolean => {
    if (isMember(callee) && callee.property.name === "t") {
      const object = unwrap(callee.object);
      if (object.type === "Identifier") return !namespaces.has(object.name) && scope.lookup(object.name) === null;
      return isMember(object);
    }
    if (callee.type === "CallExpression" && isMember(callee.callee) && callee.callee.property.name === "get") {
      const [arg] = callee.arguments as Node[];
      return arg?.type === "StringLiteral" && arg.value === "t";
    }
    return false;
  };

  const SKIP_KEYS = new Set(["type", "loc", "start", "end", "range", "extra", "leadingComments", "trailingComments", "innerComments", "typeAnnotation", "typeParameters", "returnType"]);

  const walk = (node: Node, scope: Scope): void => {
    if (!node || typeof node.type !== "string") return;
    let inner = scope;
    switch (node.type) {
      case "Program":
      case "BlockStatement":
      case "StaticBlock":
        inner = new Scope(scope);
        for (const stmt of node.body as Node[]) declareStatement(stmt, inner);
        if (node.type === "Program") programScope = inner;
        break;
      case "FunctionDeclaration":
      case "FunctionExpression":
      case "ArrowFunctionExpression":
      case "ObjectMethod":
      case "ClassMethod":
      case "ClassPrivateMethod":
        inner = new Scope(scope);
        for (const param of node.params as Node[]) declarePattern(param, inner);
        // withRequestLocale(req, (t, locale) => …)
        if (tParamFunctions.has(node) && node.params[0]?.type === "Identifier") inner.declare(node.params[0].name, "t");
        break;
      case "CatchClause":
        inner = new Scope(scope);
        declarePattern(node.param, inner);
        break;
      case "ForStatement":
      case "ForInStatement":
      case "ForOfStatement": {
        inner = new Scope(scope);
        const head = node.type === "ForStatement" ? node.init : node.left;
        if (head?.type === "VariableDeclaration") declareStatement(head, inner);
        break;
      }
      case "SwitchStatement":
        inner = new Scope(scope);
        for (const kase of node.cases as Node[]) for (const stmt of kase.consequent as Node[]) declareStatement(stmt, inner);
        break;
      case "CallExpression":
      case "OptionalCallExpression": {
        const callee = unwrap(node.callee);
        if (callee.type === "Identifier") {
          const binding = scope.lookup(callee.name);
          if (binding === "t") handleTCall(node, scope);
          else if (binding === "d") handleDCall(node);
        } else if (isMember(callee) && callee.object.type === "Identifier" && callee.property.name === "resolve" && scope.lookup(callee.object.name) === "t") {
          // t.resolve("…", values) (@generic-translation/node runtime translation)
          handleTCall(node, scope);
        } else if (usesNode && isRequestT(callee, scope)) {
          // req.t("…") / request.t("…") from genericTranslationExpress / genericTranslationFastify, c.get("t")("…") from genericTranslationHono
          handleTCall(node, scope);
        }
        const resolved = resolveCallee(node.callee);
        if (resolved === "msg") handleMsgCall(node);
        else if (resolved === "withRequestLocale") {
          const fn = (node.arguments as Node[])[1];
          if (fn && (fn.type === "ArrowFunctionExpression" || fn.type === "FunctionExpression")) tParamFunctions.add(fn);
        }
        break;
      }
      case "JSXElement":
        if (!consumed.has(node) && resolveJsxName(node.openingElement.name) === "T") handleTElement(node);
        break;
    }
    for (const key of Object.keys(node)) {
      if (SKIP_KEYS.has(key)) continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const item of value) if (item && typeof item.type === "string") walk(item, inner);
      } else if (value && typeof value.type === "string") {
        walk(value, inner);
      }
    }
  };

  const root = new Scope();
  for (const name of assumed) root.declare(name, "t");
  let programScope: Scope | undefined;
  walk(ast.program, root);
  entries.sort((a, b) => a.line - b.line || a.column - b.column);
  diagnostics.sort((a, b) => a.line - b.line || a.column - b.column);
  return { entries, diagnostics, topLevelT: programScope?.namesOf("t") ?? [], genericTranslationImports: imported };
}
