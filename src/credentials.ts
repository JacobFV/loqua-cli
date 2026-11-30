import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface StoredCredentials {
  token: string;
  baseUrl?: string;
  email?: string;
  userId?: string;
  savedAt?: string;
}

export function configDir(env: Record<string, string | undefined> = process.env): string {
  if (env.GENERIC_TRANSLATION_CONFIG_DIR) return env.GENERIC_TRANSLATION_CONFIG_DIR;
  const base = env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return path.join(base, "generic-translation");
}

export function credentialsPath(env: Record<string, string | undefined> = process.env): string {
  return path.join(configDir(env), "credentials.json");
}

export function readCredentials(env: Record<string, string | undefined> = process.env): StoredCredentials | undefined {
  try {
    const parsed = JSON.parse(fs.readFileSync(credentialsPath(env), "utf8")) as StoredCredentials;
    return typeof parsed?.token === "string" && parsed.token ? parsed : undefined;
  } catch {
    return undefined;
  }
}

export function writeCredentials(creds: StoredCredentials, env: Record<string, string | undefined> = process.env): string {
  const file = credentialsPath(env);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify({ ...creds, savedAt: new Date().toISOString() }, null, 2) + "\n", { mode: 0o600 });
  // writeFileSync only applies `mode` when creating the file.
  fs.chmodSync(file, 0o600);
  return file;
}

export function clearCredentials(env: Record<string, string | undefined> = process.env): boolean {
  try {
    fs.unlinkSync(credentialsPath(env));
    return true;
  } catch {
    return false;
  }
}
