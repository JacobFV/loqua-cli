// Content hash of everything that goes into action/dist/cli.cjs (sources + dependency ranges).
// Shared by scripts/build-action.mjs and test/action-bundle.test.ts so a stale bundle is detected.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

export function sourceHash(root) {
  const hash = crypto.createHash("sha256");
  const files = listFiles(path.join(root, "src")).map((f) => path.relative(root, f).split(path.sep).join("/")).sort();
  for (const rel of files) {
    hash.update(rel + "\0");
    hash.update(fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n"));
    hash.update("\0");
  }
  const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
  hash.update(JSON.stringify({ version: pkg.version, dependencies: pkg.dependencies, core: pkg.devDependencies?.["@generic-translation/core"] }));
  return hash.digest("hex").slice(0, 16);
}
