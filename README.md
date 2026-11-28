# @loqua/cli

> **Not on npm yet.** `@loqua/cli` and the other `@loqua/*` packages are not published to the npm registry yet, so the `npm install` / `npx` commands below will not work as written until they are. For now, clone [JacobFV/loqua](https://github.com/JacobFV/loqua) with `--recurse-submodules`, run `pnpm run bootstrap`, and link the packages (`pnpm add link:/path/to/loqua/packages/react`), or run the CLI with `node /path/to/loqua/packages/cli/dist/cli.js`. [`action/dist/cli.cjs`](./action/dist/cli.cjs) in this repository is a single-file build with every dependency inlined: `node cli.cjs --help` works with no install at all.

The command line tool for [Loqua](https://loqua-web.jacobfv123.workers.dev), AI-powered
internationalization. It finds every translatable string in your app and sends only the new
ones to the Loqua API. It then writes the translated locale files your app loads at runtime.

```sh
npm install -D @loqua/cli
npx loqua init        # detect your framework, write loqua.config.json, set up credentials
npx loqua translate   # extract → translate → write public/_loqua/<locale>.json
```

The package is `@loqua/cli`; the command it installs is `loqua`. Without installing it first,
use `npx @loqua/cli <command>` (for example `npx @loqua/cli init`).

- Static extraction of `<T>`, `t()`, `msg()` and dictionary entries from TS/TSX/JS/JSX and Vue
  single-file components, for `@loqua/react`, `@loqua/react-native`, `@loqua/tanstack-start`,
  `@loqua/vue` and `@loqua/node`. It produces the same message strings and hashes as those
  runtimes (all of them use `@loqua/core`).
- Incremental: `loqua.lock.json` records what is already translated, so repeat runs send
  only changes.
- Translates whole files (JSON, YAML, Markdown, PO, …) through the `files` config.
- Works in CI. Spinners turn into plain lines, `--json` gives machine output, and exit codes
  are meaningful. A ready-made [GitHub Action](./action/README.md) opens pull requests with
  the updated locale files.

Requires Node.js 20 or newer. `@loqua/core` is bundled, so the package has no Loqua runtime
dependencies.

## Install

```sh
npm install --save-dev @loqua/cli   # or pnpm add -D @loqua/cli / yarn add -D @loqua/cli
npx loqua --help                    # once installed, `npx loqua` runs the local binary
npx @loqua/cli --help               # one-off, without adding it to package.json
```

(`npx loqua` without `@loqua/cli` installed would fetch the unrelated npm package `loqua`.)

## Quick start

```sh
npm install -D @loqua/cli
npx loqua login                   # email + password; the session is stored in ~/.config/loqua
npx loqua init --create-project   # writes loqua.config.json, creates a project + API key in .env.local
npx loqua translate
```

In your app (see `@loqua/react`):

```tsx
import { T, Var, useLoqua } from "@loqua/react";

export function Greeting({ name }: { name: string }) {
  const t = useLoqua();
  return (
    <>
      <T>Hello <b><Var name="name">{name}</Var></b>, welcome back!</T>
      <button>{t("Save changes")}</button>
    </>
  );
}
```

`loqua translate` extracts `Hello <0>{name}</0>, welcome back!` and `Save changes` and
translates them into every configured locale. It writes `public/_loqua/es.json`, etc., keyed
by message hash.

The same works for server code with `@loqua/node` (`npm install @loqua/node`):

```ts
import { getLoqua, msg } from "@loqua/node";

const SUBJECT = msg("Your invoice for {month}", { context: "email subject" });

export async function invoiceEmail(month: string) {
  const t = await getLoqua();
  return { subject: t(SUBJECT, { month }), body: t("Thanks for your order!") };
}
```

and for Vue with `@loqua/vue` (`npm install @loqua/vue`), in `<script>` and in templates:

```vue
<script setup lang="ts">
import { useLoqua } from "@loqua/vue";
const t = useLoqua();
</script>

<template>
  <T>Hello <b><Var name="name">{{ name }}</Var></b>, welcome back!</T>
  <button :title="t('Save your changes')">{{ t("Save") }}</button>
</template>
```

## Configuration: `loqua.config.json`

```json
{
  "projectId": "prj_…",
  "baseUrl": "https://loqua-api.jacobfv123.workers.dev",
  "defaultLocale": "en",
  "locales": ["es", "fr", "ja"],
  "src": ["src/**/*.{ts,tsx,js,jsx}", "app/**/*.{ts,tsx,js,jsx}"],
  "dictionary": "dictionary.json",
  "output": "public/_loqua/[locale].json",
  "publish": false,
  "files": {
    "json": { "include": ["locales/[locale]/*.json"] },
    "md": { "include": ["docs/[locale]/**/*.md"], "exclude": ["docs/[locale]/drafts/**"] }
  }
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `projectId` | – | Loqua project. You can also set `LOQUA_PROJECT_ID` or pass `--project-id`. With a project API key and no id, the API's `current` alias is used. |
| `baseUrl` | hosted API | API base URL. `LOQUA_API_URL` and `--api-url` override it. |
| `defaultLocale` | `en` | Source locale of your app. |
| `locales` | `[]` | Target locales (BCP 47; `pt_br` is standardized to `pt-BR`). |
| `src` | `src/**`, `app/**` | Globs that are scanned for `<T>` / `t()` / `d()`. `node_modules`, `dist`, `build`, `.next` and `*.d.ts` are always ignored. |
| `dictionary` | – | Dictionary JSON: nested object whose leaves are `"message"` or `["message", { "context": "…" }]`; ids are dot paths. |
| `output` | `public/_loqua/[locale].json` | Where locale maps are written. The default locale's file holds the source messages. |
| `publish` | `false` | Publish to the CDN after each `loqua translate`. |
| `files` | `{}` | Whole files to translate, keyed by format (`json yaml md mdx txt html srt po strings androidxml resx xliff csv`). `[locale]` in `include` is replaced by `defaultLocale` to find sources and by each target locale for outputs. |

The config is found by walking up from the current directory. All paths are relative to the
config file's directory.

### Authentication

Every command resolves credentials in this order:

1. `--api-key <key>`
2. `LOQUA_API_KEY` from the shell, then `.env.local`, then `.env` (next to the config and in the cwd)
3. the session stored by `loqua login` in `~/.config/loqua/credentials.json` (mode 0600;
   `$XDG_CONFIG_HOME` and `LOQUA_CONFIG_DIR` are honored)

Use a project API key (`lq-api-…`) for builds and CI. Account-level commands (`projects`,
`keys`, `init --create-project`) need a user session (`lq-sess-…`).

## Commands

Global options: `--no-color`, `--quiet`, `-v/--version`, `-h/--help`.

Most commands also accept `-c/--config <path>`, `--cwd <dir>`, `--api-key <key>`,
`--project-id <id>`, `--api-url <url>` and `--json`. With `--json`, a single JSON document
goes to stdout and progress goes to stderr.

### `loqua init`

Sets up Loqua in the current project. In a terminal it runs as an interactive wizard. With
`--yes` (or in CI) it runs headless. It detects the framework (Next.js App Router or Pages
Router, Vite, Create React App, Remix, React Router, TanStack Start, React Native / Expo, plain
React, Vue / Nuxt, Node) and writes `loqua.config.json` with suitable `src` globs. The globs
include `.vue` when Vue is detected, and server directories (`server/`, `api/`, `routes/`,
`src/server/`, when they exist) when the project depends on a Node server framework
(Express, Fastify, Hono, Koa, NestJS, h3/Nuxt) or on `@loqua/node`. It can optionally create the project and an
API key through your logged-in session. It saves `LOQUA_PROJECT_ID` / `LOQUA_API_KEY` to
`.env.local`, adds that file to `.gitignore` if needed, and prints next steps (ending with a
one-line reminder that the `@loqua/*` packages are not on npm yet, while that is true).

| Option | |
| --- | --- |
| `-y, --yes` | accept detected defaults without prompting |
| `--force` | overwrite an existing `loqua.config.json` |
| `--framework <id>` | `next-app`, `next-pages`, `vite`, `cra`, `remix`, `react-router`, `tanstack-start`, `react-native`, `react`, `vue`, `node` |
| `-l, --locales <codes>` / `--default-locale <code>` | target / source locales (default `es,fr` / `en`) |
| `--src <globs>`, `--output <path>`, `--dictionary <path>` | override the suggested values |
| `--create-project [name]` | create a project via the API (needs `loqua login`); name defaults to package.json `name` |
| `--org <id>` | organization for `--create-project` |
| `--publish` | set `publish: true` |
| `--no-env` | do not write `.env.local` |

### `loqua login` / `logout` / `whoami`

```sh
loqua login                                   # prompts for email + password
loqua login --email me@acme.dev --password …  # or LOQUA_EMAIL / LOQUA_PASSWORD
loqua login --token lq-sess-…                 # store an existing session token
loqua login --signup --email … --name "Me"    # create an account
loqua whoami                                  # which credentials are in use, and whose
loqua logout                                  # end the session and delete the stored token
```

### `loqua extract` (alias `generate`)

Scans `src` and the dictionary and writes the source-locale map (`hash → message`) to
`output` for `defaultLocale`. No network access. It reports `file:line:col` errors for:

- non-literal children in `<T>` (wrap them in `<Var>`)
- dynamic `t()` arguments or `$context`
- invalid ICU messages
- plurals and branches that cannot be serialized

| Option | |
| --- | --- |
| `--dry-run` | report without writing |
| `--ignore-errors` | skip broken messages instead of exiting 1 |
| `-o, --out <path>` | write to this file (or `[locale]` template) instead of `output` |

### `loqua translate`

The command you will use most. It runs these steps:

1. Extract messages. It fails on errors unless `--ignore-errors` is set.
2. Submit messages the lock file does not mark as done, `POST /entries` in chunks of at most
   2000.
3. Poll the jobs, with a progress bar.
4. Download `/translations/:locale` for each locale and write the `output` files.
5. Process `files`: upload changed sources, wait, then download each locale to its
   `[locale]` path.
6. Publish to the CDN if `--publish` is passed or `publish` is set in the config.

If the server is missing strings the lock believed were done (for example on a new branch),
they are re-submitted automatically.

| Option | |
| --- | --- |
| `-l, --locales <codes>` | target locales (overrides the config) |
| `--default-locale <code>` | source locale (overrides the config) |
| `--dry-run` | show what would be sent; call nothing, write nothing |
| `--force` | ignore `loqua.lock.json` and ask the API to re-translate everything |
| `--publish` / `--no-publish` | override `publish` from the config |
| `--branch <name>` | translation branch. The default is detected from CI variables (`GITHUB_HEAD_REF`, `GITHUB_REF_NAME`, `CI_COMMIT_REF_NAME`, `VERCEL_GIT_COMMIT_REF`) or `git`. |
| `--timeout <seconds>` | how long to wait for jobs (default 600) |
| `--ignore-errors` | continue past extraction errors and failed translations, writing what succeeded |
| `--no-files` | skip the `files` section |
| `--json` | print a JSON summary |

### Split stages: `upload`, `status`, `download`, `publish`

Use these when a long job should not block a build:

```sh
loqua upload --json            # extract + submit; prints job ids, does not wait
loqua status job_abc --watch   # one job (wait with --watch), or omit the id for recent jobs + coverage
loqua download --job job_abc   # wait for the job, then write locale files (and `files` outputs)
loqua publish --locales es,fr  # push the latest translations to the CDN
```

`upload` takes the same flags as `translate` except `--publish`/`--timeout`. `download`
accepts `--job <id>` (repeatable), `--all` (write every translation in the project, not only
those for messages found in source), `--branch`, `--timeout`, `--ignore-errors` and
`--no-files`. `status` accepts `--watch`, `--timeout` and `--limit`.

### `loqua validate` (alias `lint`)

Runs extraction and checks existing locale files, for CI. It exits 1 on any error:

- extraction errors
- locale files that are not valid JSON
- translations that are not valid ICU
- translations whose variables or tags differ from the source (`messagesCompatible`)

Stale hashes and untranslated messages are reported as warnings. `--strict` makes them fail
too.

### `loqua configure` (alias `config`)

Runs interactively when given no flags. Headless usage:

```sh
loqua configure --add-locale de,it --remove-locale fr --publish
loqua configure --show
```

Options: `--show`, `--add-locale`, `--remove-locale`, `-l/--locales` (replace),
`--default-locale`, `--project-id`, `--src`, `--output`, `--dictionary`,
`--publish`/`--no-publish`, `--base-url`. The result is validated before it is written.

### `loqua keys create | list | revoke`

```sh
loqua keys create --name ci --permissions translations:enqueue,translations:write,files:write
loqua keys list
loqua keys revoke key_abc
```

The new key is printed once. Store it as `LOQUA_API_KEY`.

### `loqua projects list | create`

```sh
loqua projects list [--org org_abc]
loqua projects create "Marketing site" --locales es,fr --save   # --save writes projectId to the config
```

### `loqua locales`

Lists common locales with English and native names: `--search <text>`, `--configured`.

### `loqua api <METHOD> <path>`

Sends an authenticated request and prints the JSON response. `:projectId` in the path
expands to the current project.

```sh
loqua api GET /v1/me
loqua api GET /v1/projects/:projectId/stats
loqua api PUT /v1/projects/:projectId/context --data '{"instructions":"Friendly and concise."}'
loqua api POST /v1/projects/:projectId/glossary --data @term.json
loqua api GET /v1/projects/:projectId/strings -q status=missing -q locale=fr
```

## What gets extracted

Imports are recognized from `@loqua/react` (and its subpaths `@loqua/react/next`,
`@loqua/react/server`), `@loqua/react-native`, `@loqua/tanstack-start`, `@loqua/vue` and
`@loqua/node`, including their subpaths. `@loqua/react-native` and `@loqua/tanstack-start`
re-export the React surface, so they are handled exactly like `@loqua/react`. Aliases
(`import { T as Trans }`), namespace imports (`L.T`, `L.useLoqua()`) and CommonJS `require`
destructuring are all supported. Components named `T` imported from elsewhere are ignored.

Files are scanned when they match `src`: `.ts .tsx .js .jsx .mjs .cjs …` with Babel, and `.vue`
single-file components as described [below](#vue-single-file-components).

### `<T>` → message

The CLI builds core's `JsxNode` tree from the JSX AST and calls `serializeJsx`, which is
exactly what the runtime does with React children:

| JSX inside `<T>` | `JsxNode` | Message |
| --- | --- | --- |
| text (`JSXText`) | `text` after `cleanJsxText` (Babel's JSX whitespace rules) | escaped text |
| `{"literal"}`, `{'x' + 'y'}`, `` {`no-subst`} `` | `text` | escaped text |
| `{null}`, `{true}`, `{false}`, `{undefined}`, `{/* comment */}` | nothing | – |
| any other element / component, or `<Fragment key=…>` | `element` | `<0>…</0>`, `<1/>` |
| `<>…</>` / `<Fragment>` without key | transparent (children flattened) | – |
| `<Var name?>` / `<Num>` / `<Currency currency>` / `<DateTime>` | `var` (children ignored: they are the value) | `{name}`, `{n, number}`, `{p, number, ::currency/USD}`, `{d, date, medium}`; unnamed → `v0`, `v1`, … |
| `<Plural n name? zero one two few many other>` | `plural`; children become `other` when there is no `other` prop | `{n, plural, =0 {…} one {…} … other {…}}` |
| `<Branch branch name? key={…}>children</Branch>` | `branch`; every non-reserved prop is a key, children are the fallback (`other` prop only when there are no children) | `{branch, select, key {…} other {…}}` |
| nested `<T>` | `element` (with a warning) | `<N>…</N>` |
| any other `{expression}` | error `non_literal_child` | – |

Prop values (`one="…"`, `pro={<>…</>}`) go through the same conversion. The `context` prop
(string literal) is part of the hash. `id` is metadata only.

### `t()` and dictionaries

`const t = useLoqua()` or `const t = await getLoqua()`. The first argument to `t(...)` must
be a string literal, a template literal without substitutions, or a concatenation of
literals. `$context` must be a literal, and `$id` is read if it is a literal. The CLI warns
when a `{variable}` in the message has no value in the second argument. `d("nav.home")`
calls on `useDictionary()` / `getDictionary()` are checked against the dictionary file.

Hash: `sha256(JSON.stringify(["ICU", message, context ?? ""]))`, first 32 hex characters,
identical to the runtime.

### `@loqua/node`

| Code | Extracted |
| --- | --- |
| `const t = await getLoqua()` / `getLoqua("es")` | `t("…", { $context, $id })` calls, and `t.resolve("…")` |
| `msg("…", { context, id })` | the descriptor's message (kind `msg`). `t(DESCRIPTOR)` is then not an error, also when the descriptor is imported or a member (`MESSAGES.subject`). |
| `getDictionary()` | `d("id")` calls are checked against the dictionary file |
| `req.t("…")` / `request.t("…")` (`loquaExpress`, `loquaFastify`), `const { t } = req`, Hono `c.get("t")("…")` | `t` calls. Enabled in files that import anything from `@loqua/node`, a type-only import such as `import type { LoquaRequestExtensions } from "@loqua/node"` included. |
| `withRequestLocale(req, (t, locale) => …)` | the callback's first parameter is a `t` |
| `tx(text)` | nothing: it translates arbitrary runtime text and is never extracted |

Every message hashes exactly like `@loqua/node` does at runtime (`hashSourceSync({ source,
context })`); `test/node-parity.test.ts` checks this against the built `../node` package.

### Vue single-file components

- `<script>` and `<script setup>` blocks (`lang` `js`, `ts`, `jsx`, `tsx`) are extracted like
  any other module: `const t = useLoqua()` from `@loqua/vue`, then `t("…")`.
- Template expressions are extracted as `t()` calls: interpolations (`{{ t("Save") }}`), bindings
  (`:title="t('Save')"`, `v-text`, …), event handlers (`@click="notify(t('Saved'))"`) and dynamic
  directive arguments. `t` is any top-level `useLoqua()` binding of `<script setup>` (whatever
  its name), `t` when the component imports from `@loqua/vue` (Options API `setup()` returning
  `t`), and the global `$t`. Because `}}` ends a Vue interpolation, ICU plurals such as
  `{count, plural, … {# items}}` belong in an attribute binding (`v-text="t('…')"`) or in the
  script.
- `<T>` in templates follows the normative "Serialization" section of the
  [`@loqua/vue` README](https://github.com/JacobFV/loqua-vue#serialization): Vue's own parser
  (`@vue/compiler-dom`, default `whitespace: "condense"`) produces the text; `Var`, `Num`,
  `Currency` (default `USD`), `DateTime`, `Plural` and `Branch` map to core's `JsxNode` tree
  with attributes or `<template #one>`-style slots as branches; every other tag, including
  kebab-case spellings and a nested `<T>`, is an ordinary element; message roots are trimmed;
  then `serializeJsx` gives the message. Loqua components are recognized by their exact
  PascalCase name or by a local name imported from `@loqua/vue` (`import { Var as V }`).
  `{{ … }}` outside `Var`-like content, comments, `v-if` / `v-for` / `key`, `<slot>`, plain
  `<template>`, `<pre>` / `<textarea>` / `v-pre`, named slots on other elements, dynamic slot
  names, `v-bind="object"` on `Plural` / `Branch` and non-literal `name` / `currency` /
  `context` / branch attributes are reported with `file:line:col`, and that `<T>` is skipped.
- Templates with `lang="pug"` (or any non-HTML `lang`) are not scanned.

## Lock file

`loqua.lock.json` sits next to the config. For each hash it records the source, context, id
and the locales known to be translated. For each `files` source it records the content hash,
file id and finished locales. Commit it; this makes CI runs incremental. Delete it or pass
`--force` to start over. A lock written for a different `projectId` is ignored.

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | success |
| 1 | extraction / validation problems, or another failure |
| 2 | usage error: bad flags, invalid or missing config |
| 3 | not authenticated, or permission missing (`unauthenticated`, `permission_missing`) |
| 4 | API or network error |
| 5 | a translation job failed, timed out, or left translations missing |

API errors are shown with their code and a hint, for example "run `loqua login`", or "this key
needs `translations:enqueue`".

## Environment variables

| Variable | |
| --- | --- |
| `LOQUA_API_KEY` | project API key (or session token) |
| `LOQUA_PROJECT_ID` | project id |
| `LOQUA_API_URL` | API base URL |
| `LOQUA_EMAIL`, `LOQUA_PASSWORD` | non-interactive `loqua login` |
| `LOQUA_CONFIG_DIR` | where `credentials.json` lives (default `~/.config/loqua`) |
| `LOQUA_POLL_INTERVAL_MS` | job polling interval (default 1500) |
| `NO_COLOR`, `CI` | disable colors / live spinners |

## Programmatic use

```ts
import { run, extractProject, loadConfig } from "@loqua/cli";

const code = await run(["translate", "--json"]);           // returns the exit code
const { config, root } = loadConfig({ cwd: process.cwd() });
const { unique, diagnostics } = await extractProject(root, config);
```

## Development

```sh
pnpm install
pnpm build      # tsup → dist/cli.js (bin) + dist/index.js, @loqua/core bundled;
                # then scripts/build-action.mjs → action/dist/cli.cjs (everything bundled)
pnpm test       # vitest: extractor fixtures, config, paths, lock, e2e against a mock API
pnpm typecheck
```

`@loqua/core` and `@loqua/react` are devDependencies with real ranges (`^0.1.0`);
`pnpm-workspace.yaml` `overrides` link them to `../core` and `../react` for local development.

`test/react-parity.test.ts` compares extraction against the built `../react` runtime and its
example app when they exist, and skips otherwise. `test/node-parity.test.ts` does the same for
`../node`, and `test/vue-extraction.test.ts` runs the `@loqua/vue` serialization fixtures from
`../vue/test/fixtures` when they exist.

`action/dist/cli.cjs` is committed because the GitHub Action runs it directly. Its first line
embeds a hash of `src/` and the dependency ranges; `test/action-bundle.test.ts` fails when that
hash is stale, so run `pnpm build` and commit the result after changing the source.

### Publishing

`pnpm publish` runs `prepublishOnly` (build + test). The tarball contains only `dist/`,
`README.md`, `LICENSE` and `package.json` (`pnpm pack` to check). `publishConfig.access` is
`public`. When the packages are on npm, set `PREPUBLISH_NOTICE` in `src/notice.ts` to `null`
and remove the "Not on npm yet" notes from the READMEs.

## License

MIT © Loqua contributors
