import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { run } from "../../src/program.js";
import { configureUi, resetUi } from "../../src/ui.js";

/** The spec's hash, computed independently of @generic-translation/core. */
export function specHash(source: string, context = "", dataFormat = "ICU"): string {
  return createHash("sha256").update(JSON.stringify([dataFormat, source, context]), "utf8").digest("hex").slice(0, 32);
}

export function tmpDir(prefix = "generic-translation-cli-"): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export function writeFiles(root: string, files: Record<string, string | object>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof content === "string" ? content : JSON.stringify(content, null, 2) + "\n");
  }
}

export function readJson<T = any>(file: string): T {
  return JSON.parse(fs.readFileSync(file, "utf8")) as T;
}

export interface CliResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Parsed stdout when it is JSON. */
  json: any;
}

/** Run the CLI in-process with captured output. */
export async function cli(args: string[]): Promise<CliResult> {
  let stdout = "";
  let stderr = "";
  resetUi();
  configureUi({ out: (s) => (stdout += s), err: (s) => (stderr += s), interactive: false, color: false });
  const code = await run(args);
  resetUi();
  let json: any;
  try {
    json = JSON.parse(stdout);
  } catch {
    json = undefined;
  }
  return { code, stdout, stderr, json };
}

/** Isolate env vars the CLI reads so the developer's own shell does not leak into tests. */
export function isolateEnv(extra: Record<string, string> = {}): () => void {
  const keys = ["GENERIC_TRANSLATION_API_KEY", "GENERIC_TRANSLATION_PROJECT_ID", "GENERIC_TRANSLATION_API_URL", "GENERIC_TRANSLATION_CONFIG_DIR", "GENERIC_TRANSLATION_POLL_INTERVAL_MS", "GENERIC_TRANSLATION_EMAIL", "GENERIC_TRANSLATION_PASSWORD", "GITHUB_HEAD_REF", "GITHUB_REF_NAME", "CI_COMMIT_REF_NAME", "VERCEL_GIT_COMMIT_REF", "XDG_CONFIG_HOME"];
  const saved: Record<string, string | undefined> = {};
  for (const key of keys) {
    saved[key] = process.env[key];
    delete process.env[key];
  }
  Object.assign(process.env, { GENERIC_TRANSLATION_POLL_INTERVAL_MS: "2", ...extra });
  return () => {
    for (const key of keys) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  };
}
