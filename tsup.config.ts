import { defineConfig } from "tsup";

export default defineConfig({
  entry: { cli: "src/cli.ts", index: "src/index.ts" },
  format: ["esm"],
  target: "node20",
  platform: "node",
  clean: true,
  splitting: true,
  sourcemap: false,
  dts: false,
  // @generic-translation/core is linked during development; bundle it so the published CLI is self-contained.
  noExternal: ["@generic-translation/core"],
});
