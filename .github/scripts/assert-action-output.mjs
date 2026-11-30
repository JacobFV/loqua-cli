// Checks what the Generic Translation action wrote for test-fixtures/action-app (used by action-e2e.yml).
// Usage: node .github/scripts/assert-action-output.mjs <app-dir>
import fs from "node:fs";
import path from "node:path";

const app = path.resolve(process.argv[2] ?? "test-fixtures/action-app");
const config = JSON.parse(fs.readFileSync(path.join(app, "generic-translation.config.json"), "utf8"));
const failures = [];
const fail = (msg) => failures.push(msg);

const CJK = /[぀-ヿ㐀-鿿]/;
const SPANISH = /[áéíóúñ¿¡]|\b(el|la|los|las|de|tu|su|tienes|guardar|cambios|hola|bienvenid[oa]|configuraci[oó]n|cancelar|mensaje|pedido)\b/i;
/** ICU argument names and numbered tags, which translations must keep. */
function placeholders(message) {
  const names = [...message.matchAll(/\{\s*([A-Za-z_$][\w$]*)\s*[,}]/g)].map((m) => m[1]);
  const tags = [...message.matchAll(/<\/?(\d+)\/?>/g)].map((m) => m[0]);
  return JSON.stringify([[...new Set(names)].sort(), tags.sort()]);
}

function readJson(rel) {
  const file = path.join(app, rel);
  if (!fs.existsSync(file)) {
    fail(`${rel} was not written`);
    return undefined;
  }
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (err) {
    fail(`${rel} is not valid JSON: ${err.message}`);
    return undefined;
  }
}

function flatten(value, prefix = "", out = {}) {
  if (typeof value === "string") out[prefix] = value;
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) flatten(v, prefix ? `${prefix}.${k}` : k, out);
  return out;
}

function compare(label, source, translated, locale) {
  const keys = Object.keys(source);
  if (keys.length === 0) fail(`${label}: the source has no messages`);
  let differing = 0;
  for (const key of keys) {
    const src = source[key];
    const out = translated[key];
    if (typeof out !== "string" || out.trim() === "") {
      fail(`${label}: missing translation for ${key} (${JSON.stringify(src)})`);
      continue;
    }
    if (placeholders(out) !== placeholders(src)) fail(`${label}: variables/tags changed for ${key}: ${JSON.stringify(src)} -> ${JSON.stringify(out)}`);
    if (out !== src) differing++;
    if (locale === "ja" && !CJK.test(out)) fail(`${label}: ${JSON.stringify(out)} does not look Japanese`);
  }
  if (locale === "es") {
    const spanish = keys.filter((k) => typeof translated[k] === "string" && SPANISH.test(translated[k])).length;
    if (spanish < Math.ceil(keys.length / 2)) fail(`${label}: only ${spanish}/${keys.length} values look Spanish`);
  }
  if (differing < keys.length) fail(`${label}: ${keys.length - differing}/${keys.length} values are identical to the English source`);
  console.log(`${label}: ${keys.length} messages, ${differing} translated`);
  for (const key of keys) console.log(`  ${JSON.stringify(source[key])} -> ${JSON.stringify(translated[key])}`);
}

const outputFor = (locale) => config.output.replaceAll("[locale]", locale);
const source = readJson(outputFor(config.defaultLocale)) ?? {};
for (const locale of config.locales) {
  const translated = readJson(outputFor(locale));
  if (translated) compare(outputFor(locale), source, translated, locale);
}

for (const group of Object.values(config.files ?? {})) {
  for (const pattern of group.include) {
    const dir = path.dirname(pattern.replaceAll("[locale]", config.defaultLocale));
    for (const name of fs.readdirSync(path.join(app, dir))) {
      const rel = path.join(dir, name);
      const src = flatten(readJson(rel));
      for (const locale of config.locales) {
        const outRel = path.join(path.dirname(pattern.replaceAll("[locale]", locale)), name);
        const out = readJson(outRel);
        if (out) compare(outRel, src, flatten(out), locale);
      }
    }
  }
}

if (process.env.GENERIC_TRANSLATION_CHANGED !== undefined && process.env.GENERIC_TRANSLATION_CHANGED !== "true") fail(`the action's "changed" output is ${JSON.stringify(process.env.GENERIC_TRANSLATION_CHANGED)}, expected "true"`);
if (process.env.GENERIC_TRANSLATION_RESULT !== undefined) {
  try {
    const result = JSON.parse(process.env.GENERIC_TRANSLATION_RESULT);
    console.log(`result output: ${JSON.stringify(result).slice(0, 300)}`);
  } catch {
    fail(`the action's "result" output is not JSON: ${process.env.GENERIC_TRANSLATION_RESULT.slice(0, 200)}`);
  }
}

if (failures.length > 0) {
  console.error(`\n${failures.length} problem(s):`);
  for (const f of failures) console.error(`- ${f}`);
  process.exit(1);
}
console.log("\nAll locale files are present, valid, translated, and keep their variables.");
