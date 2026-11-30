# @generic-translation/cli

> **Not on npm yet.** `@generic-translation/cli` and the other `@generic-translation/*` packages are not published to the npm registry yet, so the `npm install` / `npx` commands below will not work as written until they are. For now, clone [generic-translation/generic-translation](https://github.com/generic-translation/generic-translation) with `--recurse-submodules`, run `pnpm run bootstrap`, and link the packages (`pnpm add link:/path/to/generic-translation/packages/react`), or run the CLI with `node /path/to/generic-translation/packages/cli/dist/cli.js`. [`action/dist/cli.cjs`](./action/dist/cli.cjs) in this repository is a single-file build with every dependency inlined: `node cli.cjs --help` works with no install at all.

The command line tool for [Generic Translation](https://generic-translation.pages.dev), AI-powered
internationalization. It finds every translatable string in your app and sends only the new
ones to the Generic Translation API. It then writes the translated locale files your app loads at runtime.

```sh
npm install -D @generic-translation/cli
npx generic-translation init        # detect your framework, write generic-translation.config.json, set up credentials
npx generic-translation translate   # extract → translate → write public/_generic-translation/<locale>.json
```

The package is `@generic-translation/cli`; the command it installs is `generic-translation`. Without installing it first,
use `npx @generic-translation/cli <command>` (for example `npx @generic-translation/cli init`).

- Static extraction of `<T>`, `t()`, `msg()` and dictionary entries from TS/TSX/JS/JSX and Vue
  single-file components, for `@generic-translation/react`, `@generic-translation/react-native`, `@generic-translation/tanstack-start`,
  `@generic-translation/vue` and `@generic-translation/node`. It produces the same message strings and hashes as those
  runtimes (all of them use `@generic-translation/core`).
- Incremental: `generic-translation.lock.json` records what is already translated, so repeat runs send
  only changes.
- Translates whole files (JSON, YAML, Markdown, PO, …) through the `files` config.
- Works in CI. Spinners turn into plain lines, `--json` gives machine output, and exit codes
  are meaningful. A ready-made [GitHub Action](./action/README.md) opens pull requests with
  the updated locale files.

Requires Node.js 20 or newer. `@generic-translation/core` is bundled, so the package has no Generic Translation runtime
dependencies.

## Install

```sh
npm install --save-dev @generic-translation/cli   # or pnpm add -D @generic-translation/cli / yarn add -D @generic-translation/cli
npx generic-translation --help                    # once installed, `npx generic-translation` runs the local binary
npx @generic-translation/cli --help               # one-off, without adding it to package.json
```

(`npx generic-translation` without `@generic-translation/cli` installed would fetch the unrelated npm package `generic-translation`.)

## Quick start

```sh
npm install -D @generic-translation/cli
npx generic-translation login                   # email + password; the session is stored in ~/.config/generic-translation
npx generic-translation init --create-project   # writes generic-translation.config.json, creates a project + API key in .env.local
npx generic-translation translate
```

In your app (see `@generic-translation/react`):

```tsx
import { T, Var, useGenericTranslation } from "@generic-translation/react";

export function Greeting({ name }: { name: string }) {
  const t = useGenericTranslation();
  return (
    <>
      <T>Hello <b><Var name="name">{name}</Var></b>, welcome back!</T>
      <button>{t("Save changes")}</button>
    </>
  );
}
```

`generic-translation translate` extracts `Hello <0>{name}</0>, welcome back!` and `Save changes` and
translates them into every configured locale. It writes `public/_generic-translation/es.json`, etc., keyed
by message hash.

The same works for server code with `@generic-translation/node` (`npm install @generic-translation/node`):

```ts
import { getGenericTranslation, msg } from "@generic-translation/node";

const SUBJECT = msg("Your invoice for {month}", { context: "email subject" });

export async function invoiceEmail(month: string) {
  const t = await getGenericTranslation();
  return { subject: t(SUBJECT, { month }), body: t("Thanks for your order!") };
}
```

and for Vue with `@generic-translation/vue` (`npm install @generic-translation/vue`), in `<script>` and in templates:

```vue
<script setup lang="ts">
import { useGenericTranslation } from "@generic-translation/vue";
const t = useGenericTranslation();
</script>

<template>
  <T>Hello <b><Var name="name">{{ name }}</Var></b>, welcome back!</T>
  <button :title="t('Save your changes')">{{ t("Save") }}</button>
</template>
```

## Configuration: `generic-translation.config.json`

```json
{
  "projectId": "prj_…",
  "baseUrl": "https://generic-translation-api.jacobfv123.workers.dev",
  "defaultLocale": "en",
  "locales": ["es", "fr", "ja"],
  "src": ["src/**/*.{ts,tsx,js,jsx}", "app/**/*.{ts,tsx,js,jsx}"],
  "dictionary": "dictionary.json",
  "output": "public/_generic-translation/[locale].json",
  "publish": false,
  "files": {
    "json": { "include": ["locales/[locale]/*.json"] },
    "md": { "include": ["docs/[locale]/**/*.md"], "exclude": ["docs/[locale]/drafts/**"] }
  }
}
```

| Field | Default | Meaning |
| --- | --- | --- |
| `projectId` | – | Generic Translation project. You can also set `GENERIC_TRANSLATION_PROJECT_ID` or pass `--project-id`. With a project API key and no id, the API's `current` alias is used. |
| `baseUrl` | hosted API | API base URL. `GENERIC_TRANSLATION_API_URL` and `--api-url` override it. |
| `defaultLocale` | `en` | Source locale of your app. |
| `locales` | `[]` | Target locales (BCP 47; `pt_br` is standardized to `pt-BR`). |
| `src` | `src/**`, `app/**` | Globs that are scanned for `<T>` / `t()` / `d()`. `node_modules`, `dist`, `build`, `.next` and `*.d.ts` are always ignored. |
| `dictionary` | – | Dictionary JSON: nested object whose leaves are `"message"` or `["message", { "context": "…" }]`; ids are dot paths. |
| `output` | `public/_generic-translation/[locale].json` | Where locale maps are written. The default locale's file holds the source messages. |
| `publish` | `false` | Publish to the CDN after each `generic-translation translate`. |
| `files` | `{}` | Whole files to translate, keyed by format (`json yaml md mdx txt html srt po strings androidxml resx xliff csv`). `[locale]` in `include` is replaced by `defaultLocale` to find sources and by each target locale for outputs. |

The config is found by walking up from the current directory. All paths are relative to the
config file's directory.

### Authentication

Every command resolves credentials in this order:

1. `--api-key <key>`
2. `GENERIC_TRANSLATION_API_KEY` from the shell, then `.env.local`, then `.env` (next to the config and in the cwd)
3. the session stored by `generic-translation login` in `~/.config/generic-translation/credentials.json` (mode 0600;
   `$XDG_CONFIG_HOME` and `GENERIC_TRANSLATION_CONFIG_DIR` are honored)

Use a project API key (`gt-api-…`) for builds and CI. Account-level commands (`projects`,
`keys`, `init --create-project`) need a user session (`gt-sess-…`).

## Commands

Global options: `--no-color`, `--quiet`, `-v/--version`, `-h/--help`.

Most commands also accept `-c/--config <path>`, `--cwd <dir>`, `--api-key <key>`,
`--project-id <id>`, `--api-url <url>` and `--json`. With `--json`, a single JSON document
goes to stdout and progress goes to stderr.

### `generic-translation init`

Sets up Generic Translation in the current project. In a terminal it runs as an interactive wizard. With
`--yes` (or in CI) it runs headless. It detects the framework (Next.js App Router or Pages
Router, Vite, Create React App, Remix, React Router, TanStack Start, React Native / Expo, plain
React, Vue / Nuxt, Node) and writes `generic-translation.config.json` with suitable `src` globs. The globs
include `.vue` when Vue is detected, and server directories (`server/`, `api/`, `routes/`,
`src/server/`, when they exist) when the project depends on a Node server framework
(Express, Fastify, Hono, Koa, NestJS, h3/Nuxt) or on `@generic-translation/node`. It can optionally create the project and an
API key through your logged-in session. It saves `GENERIC_TRANSLATION_PROJECT_ID` / `GENERIC_TRANSLATION_API_KEY` to
`.env.local`, adds that file to `.gitignore` if needed, and prints next steps (ending with a
one-line reminder that the `@generic-translation/*` packages are not on npm yet, while that is true).

| Option | |
| --- | --- |
| `-y, --yes` | accept detected defaults without prompting |
| `--force` | overwrite an existing `generic-translation.config.json` |
| `--framework <id>` | `next-app`, `next-pages`, `vite`, `cra`, `remix`, `react-router`, `tanstack-start`, `react-native`, `react`, `vue`, `node` |
| `-l, --locales <codes>` / `--default-locale <code>` | target / source locales (default `es,fr` / `en`) |
| `--src <globs>`, `--output <path>`, `--dictionary <path>` | override the suggested values |
| `--create-project [name]` | create a project via the API (needs `generic-translation login`); name defaults to package.json `name` |
| `--org <id>` | organization for `--create-project` |
| `--publish` | set `publish: true` |
| `--no-env` | do not write `.env.local` |

### `generic-translation login` / `logout` / `whoami`

```sh
generic-translation login                                   # prompts for email + password
generic-translation login --email me@acme.dev --password …  # or GENERIC_TRANSLATION_EMAIL / GENERIC_TRANSLATION_PASSWORD
generic-translation login --token gt-sess-…                 # store an existing session token
generic-translation login --signup --email … --name "Me"    # create an account
generic-translation whoami                                  # which credentials are in use, and whose
generic-translation logout                                  # end the session and delete the stored token
```

### `generic-translation extract` (alias `generate`)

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

### `generic-translation translate`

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
| `--force` | ignore `generic-translation.lock.json` and ask the API to re-translate everything |
| `--publish` / `--no-publish` | override `publish` from the config |
| `--branch <name>` | translation branch. The default is detected from CI variables (`GITHUB_HEAD_REF`, `GITHUB_REF_NAME`, `CI_COMMIT_REF_NAME`, `VERCEL_GIT_COMMIT_REF`) or `git`. |
| `--timeout <seconds>` | how long to wait for jobs (default 600) |
| `--ignore-errors` | continue past extraction errors and failed translations, writing what succeeded |
| `--no-files` | skip the `files` section |
| `--json` | print a JSON summary |

### Split stages: `upload`, `status`, `download`, `publish`

Use these when a long job should not block a build:

```sh
generic-translation upload --json            # extract + submit; prints job ids, does not wait
generic-translation status job_abc --watch   # one job (wait with --watch), or omit the id for recent jobs + coverage
generic-translation download --job job_abc   # wait for the job, then write locale files (and `files` outputs)
generic-translation publish --locales es,fr  # push the latest translations to the CDN
```

`upload` takes the same flags as `translate` except `--publish`/`--timeout`. `download`
accepts `--job <id>` (repeatable), `--all` (write every translation in the project, not only
those for messages found in source), `--branch`, `--timeout`, `--ignore-errors` and
`--no-files`. `status` accepts `--watch`, `--timeout` and `--limit`.

### `generic-translation validate` (alias `lint`)

Runs extraction and checks existing locale files, for CI. It exits 1 on any error:

- extraction errors
- locale files that are not valid JSON
- translations that are not valid ICU
- translations whose variables or tags differ from the source (`messagesCompatible`)

Stale hashes and untranslated messages are reported as warnings. `--strict` makes them fail
too.

### `generic-translation configure` (alias `config`)

Runs interactively when given no flags. Headless usage:

```sh
generic-translation configure --add-locale de,it --remove-locale fr --publish
generic-translation configure --show
```

Options: `--show`, `--add-locale`, `--remove-locale`, `-l/--locales` (replace),
`--default-locale`, `--project-id`, `--src`, `--output`, `--dictionary`,
`--publish`/`--no-publish`, `--base-url`. The result is validated before it is written.

### `generic-translation keys create | list | revoke`

```sh
generic-translation keys create --name ci --permissions translations:enqueue,translations:write,files:write
generic-translation keys list
generic-translation keys revoke key_abc
```

The new key is printed once. Store it as `GENERIC_TRANSLATION_API_KEY`.

### `generic-translation projects list | create`

```sh
generic-translation projects list [--org org_abc]
generic-translation projects create "Marketing site" --locales es,fr --save   # --save writes projectId to the config
```

### `generic-translation locales`

Lists common locales with English and native names: `--search <text>`, `--configured`.

### `generic-translation api <METHOD> <path>`

Sends an authenticated request and prints the JSON response. `:projectId` in the path
expands to the current project.

```sh
generic-translation api GET /v1/me
generic-translation api GET /v1/projects/:projectId/stats
generic-translation api PUT /v1/projects/:projectId/context --data '{"instructions":"Friendly and concise."}'
generic-translation api POST /v1/projects/:projectId/glossary --data @term.json
generic-translation api GET /v1/projects/:projectId/strings -q status=missing -q locale=fr
```

## What gets extracted

Imports are recognized from `@generic-translation/react` (and its subpaths `@generic-translation/react/next`,
`@generic-translation/react/server`), `@generic-translation/react-native`, `@generic-translation/tanstack-start`, `@generic-translation/vue` and
`@generic-translation/node`, including their subpaths. `@generic-translation/react-native` and `@generic-translation/tanstack-start`
re-export the React surface, so they are handled exactly like `@generic-translation/react`. Aliases
(`import { T as Trans }`), namespace imports (`L.T`, `L.useGenericTranslation()`) and CommonJS `require`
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

`const t = useGenericTranslation()` or `const t = await getGenericTranslation()`. The first argument to `t(...)` must
be a string literal, a template literal without substitutions, or a concatenation of
literals. `$context` must be a literal, and `$id` is read if it is a literal. The CLI warns
when a `{variable}` in the message has no value in the second argument. `d("nav.home")`
calls on `useDictionary()` / `getDictionary()` are checked against the dictionary file.

Hash: `sha256(JSON.stringify(["ICU", message, context ?? ""]))`, first 32 hex characters,
identical to the runtime.

### `@generic-translation/node`

| Code | Extracted |
| --- | --- |
| `const t = await getGenericTranslation()` / `getGenericTranslation("es")` | `t("…", { $context, $id })` calls, and `t.resolve("…")` |
| `msg("…", { context, id })` | the descriptor's message (kind `msg`). `t(DESCRIPTOR)` is then not an error, also when the descriptor is imported or a member (`MESSAGES.subject`). |
| `getDictionary()` | `d("id")` calls are checked against the dictionary file |
| `req.t("…")` / `request.t("…")` (`genericTranslationExpress`, `genericTranslationFastify`), `const { t } = req`, Hono `c.get("t")("…")` | `t` calls. Enabled in files that import anything from `@generic-translation/node`, a type-only import such as `import type { GenericTranslationRequestExtensions } from "@generic-translation/node"` included. |
| `withRequestLocale(req, (t, locale) => …)` | the callback's first parameter is a `t` |
| `tx(text)` | nothing: it translates arbitrary runtime text and is never extracted |

Every message hashes exactly like `@generic-translation/node` does at runtime (`hashSourceSync({ source,
context })`); `test/node-parity.test.ts` checks this against the built `../node` package.

### Vue single-file components

- `<script>` and `<script setup>` blocks (`lang` `js`, `ts`, `jsx`, `tsx`) are extracted like
  any other module: `const t = useGenericTranslation()` from `@generic-translation/vue`, then `t("…")`.
- Template expressions are extracted as `t()` calls: interpolations (`{{ t("Save") }}`), bindings
  (`:title="t('Save')"`, `v-text`, …), event handlers (`@click="notify(t('Saved'))"`) and dynamic
  directive arguments. `t` is any top-level `useGenericTranslation()` binding of `<script setup>` (whatever
  its name), `t` when the component imports from `@generic-translation/vue` (Options API `setup()` returning
  `t`), and the global `$t`. Because `}}` ends a Vue interpolation, ICU plurals such as
  `{count, plural, … {# items}}` belong in an attribute binding (`v-text="t('…')"`) or in the
  script.
- `<T>` in templates follows the normative "Serialization" section of the
  [`@generic-translation/vue` README](https://github.com/generic-translation/generic-translation-vue#serialization): Vue's own parser
  (`@vue/compiler-dom`, default `whitespace: "condense"`) produces the text; `Var`, `Num`,
  `Currency` (default `USD`), `DateTime`, `Plural` and `Branch` map to core's `JsxNode` tree
  with attributes or `<template #one>`-style slots as branches; every other tag, including
  kebab-case spellings and a nested `<T>`, is an ordinary element; message roots are trimmed;
  then `serializeJsx` gives the message. Generic Translation components are recognized by their exact
  PascalCase name or by a local name imported from `@generic-translation/vue` (`import { Var as V }`).
  `{{ … }}` outside `Var`-like content, comments, `v-if` / `v-for` / `key`, `<slot>`, plain
  `<template>`, `<pre>` / `<textarea>` / `v-pre`, named slots on other elements, dynamic slot
  names, `v-bind="object"` on `Plural` / `Branch` and non-literal `name` / `currency` /
  `context` / branch attributes are reported with `file:line:col`, and that `<T>` is skipped.
- Templates with `lang="pug"` (or any non-HTML `lang`) are not scanned.

## Lock file

`generic-translation.lock.json` sits next to the config. For each hash it records the source, context, id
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

API errors are shown with their code and a hint, for example "run `generic-translation login`", or "this key
needs `translations:enqueue`".

## Environment variables

| Variable | |
| --- | --- |
| `GENERIC_TRANSLATION_API_KEY` | project API key (or session token) |
| `GENERIC_TRANSLATION_PROJECT_ID` | project id |
| `GENERIC_TRANSLATION_API_URL` | API base URL |
| `GENERIC_TRANSLATION_EMAIL`, `GENERIC_TRANSLATION_PASSWORD` | non-interactive `generic-translation login` |
| `GENERIC_TRANSLATION_CONFIG_DIR` | where `credentials.json` lives (default `~/.config/generic-translation`) |
| `GENERIC_TRANSLATION_POLL_INTERVAL_MS` | job polling interval (default 1500) |
| `NO_COLOR`, `CI` | disable colors / live spinners |

## Programmatic use

```ts
import { run, extractProject, loadConfig } from "@generic-translation/cli";

const code = await run(["translate", "--json"]);           // returns the exit code
const { config, root } = loadConfig({ cwd: process.cwd() });
const { unique, diagnostics } = await extractProject(root, config);
```

## Development

```sh
pnpm install
pnpm build      # tsup → dist/cli.js (bin) + dist/index.js, @generic-translation/core bundled;
                # then scripts/build-action.mjs → action/dist/cli.cjs (everything bundled)
pnpm test       # vitest: extractor fixtures, config, paths, lock, e2e against a mock API
pnpm typecheck
```

`@generic-translation/core` and `@generic-translation/react` are devDependencies with real ranges (`^0.1.0`);
`pnpm-workspace.yaml` `overrides` link them to `../core` and `../react` for local development.

`test/react-parity.test.ts` compares extraction against the built `../react` runtime and its
example app when they exist, and skips otherwise. `test/node-parity.test.ts` does the same for
`../node`, and `test/vue-extraction.test.ts` runs the `@generic-translation/vue` serialization fixtures from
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

MIT © Generic Translation contributors
