import fs from "node:fs";
import path from "node:path";

/** Minimal dotenv parser: KEY=value, optional `export`, quotes, `#` comments. */
export function parseEnv(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_.]*)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const key = match[1]!;
    let value = match[2] ?? "";
    const quote = value[0];
    if ((quote === '"' || quote === "'" || quote === "`") && value.lastIndexOf(quote) > 0) {
      value = value.slice(1, value.lastIndexOf(quote));
      if (quote === '"') value = value.replace(/\\n/g, "\n").replace(/\\"/g, '"');
    } else {
      const hash = value.search(/\s#/);
      if (hash >= 0) value = value.slice(0, hash);
      value = value.trim();
    }
    out[key] = value;
  }
  return out;
}

export const ENV_FILES = [".env.local", ".env"];

/**
 * Environment as seen by the CLI: real process env wins, then `.env.local`, then `.env`
 * (looked up in each of `dirs`, earlier dirs first).
 */
export function loadEnv(dirs: string[], base: NodeJS.ProcessEnv = process.env): Record<string, string | undefined> {
  const merged: Record<string, string | undefined> = {};
  const seen = new Set<string>();
  for (const dir of dirs) {
    const abs = path.resolve(dir);
    if (seen.has(abs)) continue;
    seen.add(abs);
    for (const name of ENV_FILES) {
      let text: string;
      try {
        text = fs.readFileSync(path.join(abs, name), "utf8");
      } catch {
        continue;
      }
      for (const [key, value] of Object.entries(parseEnv(text))) {
        if (merged[key] === undefined) merged[key] = value;
      }
    }
  }
  for (const [key, value] of Object.entries(base)) {
    if (value !== undefined && value !== "") merged[key] = value;
  }
  return merged;
}

/** Set (or replace) variables in a dotenv file, preserving every other line. */
export function upsertEnvFile(file: string, values: Record<string, string>): void {
  let lines: string[] = [];
  try {
    lines = fs.readFileSync(file, "utf8").split(/\r?\n/);
  } catch {
    /* new file */
  }
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  for (const [key, value] of Object.entries(values)) {
    const formatted = `${key}=${/[\s#"']/.test(value) ? JSON.stringify(value) : value}`;
    const index = lines.findIndex((line) => new RegExp(`^(?:export\\s+)?${key}\\s*=`).test(line.trim()));
    if (index >= 0) lines[index] = formatted;
    else lines.push(formatted);
  }
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join("\n") + "\n", { mode: 0o600 });
}

/** Make sure `entry` is ignored by git. Returns true when the .gitignore was changed. */
export function ensureGitignored(dir: string, entry: string): boolean {
  const file = path.join(dir, ".gitignore");
  let text = "";
  try {
    text = fs.readFileSync(file, "utf8");
  } catch {
    /* new file */
  }
  const patterns = text.split(/\r?\n/).map((line) => line.trim());
  const covering = new Set([entry, `/${entry}`, ".env*", ".env.*", ".env*.local", ".env.*.local", "*.local"]);
  if (entry !== ".env.local") {
    for (const p of [".env*", ".env.*", ".env*.local", ".env.*.local", "*.local"]) covering.delete(p);
  }
  if (patterns.some((p) => covering.has(p))) return false;
  const prefix = text.length > 0 && !text.endsWith("\n") ? "\n" : "";
  fs.writeFileSync(file, `${text}${prefix}${text ? "\n" : ""}# Generic Translation credentials\n${entry}\n`);
  return true;
}
