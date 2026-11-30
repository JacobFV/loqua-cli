import { execFileSync } from "node:child_process";

/** Current branch: CI env first (detached HEAD there), then git, else undefined. */
export function detectBranch(cwd: string, env: Record<string, string | undefined> = process.env): string | undefined {
  const fromCi = env.GITHUB_HEAD_REF || env.GITHUB_REF_NAME || env.CI_COMMIT_REF_NAME || env.VERCEL_GIT_COMMIT_REF;
  if (fromCi) return fromCi;
  try {
    const out = execFileSync("git", ["rev-parse", "--abbrev-ref", "HEAD"], {
      cwd,
      stdio: ["ignore", "pipe", "ignore"],
      encoding: "utf8",
      timeout: 5000,
    }).trim();
    if (out && out !== "HEAD") return out;
  } catch {
    /* not a git repo, or git missing */
  }
  return undefined;
}
