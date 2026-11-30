import path from "node:path";
import picomatch from "picomatch";
import { glob } from "tinyglobby";

export const LOCALE_TOKEN = "[locale]";

/** Replace every `[locale]` placeholder. */
export function localePath(template: string, locale: string): string {
  return template.split(LOCALE_TOKEN).join(locale);
}

// A stand-in that no glob engine treats specially, so the pattern can be compiled first
// and the placeholder turned into a capture group afterwards.
const SENTINEL = "GENERIC_TRANSLATION0LOCALE0TOKEN";

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Compile an include pattern such as `locales/[locale]/**\/*.json` into a matcher that, for a
 * path found with `[locale]` = `sourceLocale`, can produce the same path for another locale.
 * Only the placeholder positions are substituted — a directory that merely happens to be
 * called `en` elsewhere in the path is left alone.
 */
export function compileLocalePattern(pattern: string, sourceLocale: string): { glob: string; target(sourcePath: string, locale: string): string | undefined } {
  const normalized = pattern.replace(/^\.\//, "");
  const source = picomatch.makeRe(normalized.split(LOCALE_TOKEN).join(SENTINEL), { dot: true }).source;
  let index = 0;
  const withGroups = source.split(SENTINEL).reduce((acc, part, i) => (i === 0 ? part : `${acc}(?<loc${index++}>${escapeRegex(sourceLocale)})${part}`), "");
  const regex = new RegExp(withGroups, "d");
  return {
    glob: localePath(normalized, sourceLocale),
    target(sourcePath, locale) {
      const posix = sourcePath.split(path.sep).join("/").replace(/^\.\//, "");
      const match = regex.exec(posix) as (RegExpExecArray & { indices?: { groups?: Record<string, [number, number]> } }) | null;
      const groups = match?.indices?.groups;
      if (!match || !groups) return undefined;
      const spans = Object.values(groups)
        .filter(Boolean)
        .sort((a, b) => b[0] - a[0]);
      let out = posix;
      for (const [start, end] of spans) out = out.slice(0, start) + locale + out.slice(end);
      return out;
    },
  };
}

export interface FileMapping {
  /** Source file, relative to root (posix). */
  source: string;
  /** The include pattern that matched. */
  pattern: string;
  /** Output path for a target locale, relative to root (posix). */
  target(locale: string): string;
}

/** Expand `include` patterns into source files (for `sourceLocale`) and their per-locale outputs. */
export async function mapLocaleFiles(
  root: string,
  include: string[],
  sourceLocale: string,
  exclude: string[] = [],
): Promise<FileMapping[]> {
  const seen = new Set<string>();
  const out: FileMapping[] = [];
  for (const pattern of include) {
    const compiled = compileLocalePattern(pattern, sourceLocale);
    const matches = (
      await glob([compiled.glob], {
        cwd: root,
        ignore: ["**/node_modules/**", "**/.git/**", ...exclude.map((e) => localePath(e, sourceLocale))],
        onlyFiles: true,
        dot: true,
      })
    ).sort();
    for (const match of matches) {
      const source = match.split(path.sep).join("/");
      if (seen.has(source)) continue;
      if (compiled.target(source, sourceLocale) === undefined) continue;
      seen.add(source);
      out.push({ source, pattern, target: (locale) => compiled.target(source, locale)! });
    }
  }
  return out;
}
