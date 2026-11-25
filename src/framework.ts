import fs from "node:fs";
import path from "node:path";

export type Framework =
  | "next-app"
  | "next-pages"
  | "vite"
  | "cra"
  | "remix"
  | "react-router"
  | "tanstack-start"
  | "react-native"
  | "react"
  | "vue"
  | "node";

export const FRAMEWORKS: Framework[] = ["next-app", "next-pages", "vite", "cra", "remix", "react-router", "tanstack-start", "react-native", "react", "vue", "node"];

export interface FrameworkInfo {
  id: Framework;
  label: string;
  src: string[];
  /** Where statically served assets live, so locale files can be fetched by the browser. */
  output: string;
  packages: string[];
  nextSteps: string[];
}

const SOURCE_EXT = "{ts,tsx,js,jsx}";
const VUE_SOURCE_EXT = "{ts,tsx,js,jsx,vue}";
/** Directories that usually hold server code (Express/Fastify/Hono handlers, Nuxt `server/`, API routes). */
const SERVER_DIRS = ["server", "api", "routes", "src/server"];
/** Dependencies that mean the project has a Node backend whose strings `@loqua/node` translates. */
const SERVER_DEPS = ["@loqua/node", "express", "fastify", "hono", "koa", "@nestjs/core", "h3", "nuxt"];

const exists = (root: string, rel: string) => fs.existsSync(path.join(root, rel));

function readDeps(root: string): Record<string, string> | undefined {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    return { ...pkg.devDependencies, ...pkg.dependencies };
  } catch {
    return undefined;
  }
}

/** Whether the project depends on a Node server framework (or on `@loqua/node`). */
export function hasNodeServer(root: string): boolean {
  const deps = readDeps(root) ?? {};
  return SERVER_DEPS.some((name) => name in deps);
}

/** Whether the project uses Vue (`vue` or `nuxt`). */
export function usesVue(root: string): boolean {
  const deps = readDeps(root) ?? {};
  return "vue" in deps || "nuxt" in deps;
}

function pickSrc(root: string, candidates: string[], fallback: string[], ext: string): string[] {
  const found = candidates.filter((dir) => exists(root, dir));
  // Nested candidates (src/app when src exists) are already covered by the parent glob.
  const top = [...new Set(found)].filter((dir) => !found.some((other) => other !== dir && dir.startsWith(other + "/")));
  return (top.length > 0 ? top : fallback).map((dir) => `${dir}/**/*.${ext}`);
}

const TRANSLATE_STEP = "Run `npx loqua translate` to generate your locale files (add it to your build or CI).";

export function describeFramework(id: Framework, root: string): FrameworkInfo {
  const server = id !== "node" && hasNodeServer(root);
  const vue = id === "vue" || usesVue(root);
  const ext = vue ? VUE_SOURCE_EXT : SOURCE_EXT;
  /** Source globs for `candidates`, plus server directories when a Node backend is detected. */
  const src = (candidates: string[], fallback: string[]) => pickSrc(root, server ? [...candidates, ...SERVER_DIRS] : candidates, fallback, ext);
  const serverSteps = server ? ["For server code, `npm install @loqua/node` and use `const t = await getLoqua()` or `req.t(…)` from `loquaExpress()`."] : [];

  const reactSteps = (pkg: string, provider: string, extra: string[] = []) => [
    `Install the runtime and the CLI: \`npm install ${pkg}\` and \`npm install -D @loqua/cli\``,
    provider,
    "Wrap text in `<T>…</T>` or call `const t = useLoqua()` and `t(\"Hello {name}\", { name })`.",
    ...extra,
    ...serverSteps,
    TRANSLATE_STEP,
  ];
  const withServer = (packages: string[]) => (server ? [...packages, "@loqua/node"] : packages);

  switch (id) {
    case "next-app":
      return {
        id,
        label: "Next.js (App Router)",
        src: src(["src", "app", "components", "lib"], ["app", "components"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/react"]),
        nextSteps: reactSteps("@loqua/react", "Add `<LoquaProvider>` from `@loqua/react/next` to your root `app/layout.tsx`.", [
          "In Server Components use `const t = await getLoqua()` from `@loqua/react/server`.",
        ]),
      };
    case "next-pages":
      return {
        id,
        label: "Next.js (Pages Router)",
        src: src(["src", "pages", "components", "lib"], ["pages", "components"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/react"]),
        nextSteps: reactSteps("@loqua/react", "Wrap your app in `<LoquaProvider>` inside `pages/_app.tsx`."),
      };
    case "vite":
      return {
        id,
        label: "Vite + React",
        src: src(["src"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/react"]),
        nextSteps: reactSteps("@loqua/react", "Wrap your app in `<LoquaProvider>` in `src/main.tsx`."),
      };
    case "cra":
      return {
        id,
        label: "Create React App",
        src: src(["src"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/react"]),
        nextSteps: reactSteps("@loqua/react", "Wrap your app in `<LoquaProvider>` in `src/index.js`."),
      };
    case "remix":
    case "react-router":
      return {
        id,
        label: id === "remix" ? "Remix" : "React Router",
        src: src(["app", "src"], ["app"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/react"]),
        nextSteps: reactSteps("@loqua/react", "Wrap your app in `<LoquaProvider>` in `app/root.tsx`."),
      };
    case "tanstack-start":
      return {
        id,
        label: "TanStack Start",
        src: src(["src", "app"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/tanstack-start"]),
        nextSteps: reactSteps("@loqua/tanstack-start", "Wrap your root route in `<LoquaProvider>` from `@loqua/tanstack-start`."),
      };
    case "react-native":
      return {
        id,
        label: "React Native",
        src: src(["src", "app", "components"], ["src"]),
        output: "locales/[locale].json",
        packages: withServer(["@loqua/react-native"]),
        nextSteps: reactSteps("@loqua/react-native", "Wrap your app in `<LoquaProvider>` from `@loqua/react-native` in `App.tsx`."),
      };
    case "react":
      return {
        id,
        label: "React",
        src: src(["src", "app"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/react"]),
        nextSteps: reactSteps("@loqua/react", "Wrap your app in `<LoquaProvider>` at the root of your component tree."),
      };
    case "vue":
      return {
        id,
        label: "Vue",
        src: src(["src", "app", "components", "pages", "layouts", "composables"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: withServer(["@loqua/vue"]),
        nextSteps: [
          "Install the runtime and the CLI: `npm install @loqua/vue` and `npm install -D @loqua/cli`",
          "Register Loqua in your Vue app as described in the `@loqua/vue` README.",
          "Call `const t = useLoqua()` in `<script setup>` and use `t(\"Hello {name}\", { name })` in scripts and templates.",
          ...serverSteps,
          TRANSLATE_STEP,
        ],
      };
    case "node":
      return {
        id,
        label: "Node.js",
        src: pickSrc(root, ["src", "lib", ...SERVER_DIRS], ["src"], vue ? VUE_SOURCE_EXT : SOURCE_EXT),
        output: "locales/[locale].json",
        packages: ["@loqua/node"],
        nextSteps: [
          "Install the runtime and the CLI: `npm install @loqua/node` and `npm install -D @loqua/cli`",
          "Use `const t = await getLoqua()`, `msg(\"…\")` or `req.t(\"…\")` from `loquaExpress()`; add a `dictionary.json` or `files` globs for other content.",
          TRANSLATE_STEP,
        ],
      };
  }
}

/** Guess the framework from package.json dependencies and the directory layout. */
export function detectFramework(root: string): Framework {
  const deps = readDeps(root);
  if (!deps) return "node";
  const has = (name: string) => name in deps;
  if (has("next")) {
    if (exists(root, "app") || exists(root, "src/app")) return "next-app";
    if (exists(root, "pages") || exists(root, "src/pages")) return "next-pages";
    return "next-app";
  }
  if (has("@tanstack/react-start") || has("@tanstack/start") || has("@loqua/tanstack-start")) return "tanstack-start";
  if (has("react-native") || has("expo") || has("@loqua/react-native")) return "react-native";
  if (has("@remix-run/react") || has("@remix-run/dev") || has("@remix-run/node")) return "remix";
  if (has("@react-router/dev") || has("@react-router/node")) return "react-router";
  if (has("react-scripts")) return "cra";
  if (has("vite") && (has("react") || has("@vitejs/plugin-react") || has("@vitejs/plugin-react-swc"))) return "vite";
  if (has("react")) return "react";
  if (has("vue") || has("nuxt") || has("@loqua/vue")) return "vue";
  return "node";
}
