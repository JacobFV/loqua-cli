import fs from "node:fs";
import path from "node:path";

export type Framework = "next-app" | "next-pages" | "vite" | "cra" | "remix" | "react-router" | "react" | "node";

export const FRAMEWORKS: Framework[] = ["next-app", "next-pages", "vite", "cra", "remix", "react-router", "react", "node"];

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
const exists = (root: string, rel: string) => fs.existsSync(path.join(root, rel));

function pickSrc(root: string, candidates: string[], fallback: string[]): string[] {
  const found = candidates.filter((dir) => exists(root, dir));
  // Nested candidates (src/app when src exists) are already covered by the parent glob.
  const top = found.filter((dir) => !found.some((other) => other !== dir && dir.startsWith(other + "/")));
  return (top.length > 0 ? top : fallback).map((dir) => `${dir}/**/*.${SOURCE_EXT}`);
}

export function describeFramework(id: Framework, root: string): FrameworkInfo {
  const reactSteps = (provider: string, extra: string[] = []) => [
    "Install the runtime: `npm install @loqua/react`",
    provider,
    "Wrap text in `<T>…</T>` or call `const t = useLoqua()` and `t(\"Hello {name}\", { name })`.",
    ...extra,
    "Run `npx loqua translate` to generate your locale files (add it to your build or CI).",
  ];
  switch (id) {
    case "next-app":
      return {
        id,
        label: "Next.js (App Router)",
        src: pickSrc(root, ["src", "app", "components", "lib"], ["app", "components"]),
        output: "public/_loqua/[locale].json",
        packages: ["@loqua/react"],
        nextSteps: reactSteps("Add `<LoquaProvider>` from `@loqua/react/next` to your root `app/layout.tsx`.", [
          "In Server Components use `const t = await getLoqua()` from `@loqua/react/server`.",
        ]),
      };
    case "next-pages":
      return {
        id,
        label: "Next.js (Pages Router)",
        src: pickSrc(root, ["src", "pages", "components", "lib"], ["pages", "components"]),
        output: "public/_loqua/[locale].json",
        packages: ["@loqua/react"],
        nextSteps: reactSteps("Wrap your app in `<LoquaProvider>` inside `pages/_app.tsx`."),
      };
    case "vite":
      return {
        id,
        label: "Vite + React",
        src: pickSrc(root, ["src"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: ["@loqua/react"],
        nextSteps: reactSteps("Wrap your app in `<LoquaProvider>` in `src/main.tsx`."),
      };
    case "cra":
      return {
        id,
        label: "Create React App",
        src: pickSrc(root, ["src"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: ["@loqua/react"],
        nextSteps: reactSteps("Wrap your app in `<LoquaProvider>` in `src/index.js`."),
      };
    case "remix":
    case "react-router":
      return {
        id,
        label: id === "remix" ? "Remix" : "React Router",
        src: pickSrc(root, ["app", "src"], ["app"]),
        output: "public/_loqua/[locale].json",
        packages: ["@loqua/react"],
        nextSteps: reactSteps("Wrap your app in `<LoquaProvider>` in `app/root.tsx`."),
      };
    case "react":
      return {
        id,
        label: "React",
        src: pickSrc(root, ["src", "app"], ["src"]),
        output: "public/_loqua/[locale].json",
        packages: ["@loqua/react"],
        nextSteps: reactSteps("Wrap your app in `<LoquaProvider>` at the root of your component tree."),
      };
    case "node":
      return {
        id,
        label: "Node.js",
        src: pickSrc(root, ["src", "lib"], ["src"]),
        output: "locales/[locale].json",
        packages: ["@loqua/node"],
        nextSteps: [
          "Install the runtime: `npm install @loqua/node`",
          "Add a `dictionary.json` (or `files` globs) to loqua.config.json for the content you want translated.",
          "Run `npx loqua translate` to generate your locale files (add it to your build or CI).",
        ],
      };
  }
}

/** Guess the framework from package.json dependencies and the directory layout. */
export function detectFramework(root: string): Framework {
  let deps: Record<string, string> = {};
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    deps = { ...pkg.devDependencies, ...pkg.dependencies };
  } catch {
    return "node";
  }
  const has = (name: string) => name in deps;
  if (has("next")) {
    if (exists(root, "app") || exists(root, "src/app")) return "next-app";
    if (exists(root, "pages") || exists(root, "src/pages")) return "next-pages";
    return "next-app";
  }
  if (has("@remix-run/react") || has("@remix-run/dev") || has("@remix-run/node")) return "remix";
  if (has("@react-router/dev") || has("@react-router/node")) return "react-router";
  if (has("react-scripts")) return "cra";
  if (has("vite") && (has("react") || has("@vitejs/plugin-react") || has("@vitejs/plugin-react-swc"))) return "vite";
  if (has("react")) return "react";
  return "node";
}
