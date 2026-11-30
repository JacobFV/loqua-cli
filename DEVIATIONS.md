# Deviations and clarifications (`@generic-translation/cli`)

Nothing here contradicts SPEC.md's wire contracts. The message format, hash, HTTP routes,
`generic-translation.config.json` fields and the JSX serialization rules are all used exactly as specified.
The items below record choices made where the spec is silent, plus additive extras.

## Extraction

1. **Static strings are slightly broader than "string literal".** `t()` first arguments,
   `$context`, `$id`, and `context` / `id` / `name` / `currency` props accept string
   literals, template literals without substitutions, and `+` concatenations of those. All of
   them are compile-time constants, so the hash is still static. Parentheses, `as`,
   `satisfies` and `!` wrappers are unwrapped.
2. **Children React never renders are dropped** inside `<T>`: `{null}`, `{true}`,
   `{false}`, `{undefined}` and `{/* comments */}`. They produce no `JsxNode`, as at runtime.
   Any other expression is a `non_literal_child` error.
3. **Nested `<T>`** inside `<T>` becomes a plain `element` of the outer message, with a
   `nested_t` warning. A `<T>` rendered inside a `<Var>` is a separate message.
4. **`<Plural>` / `<Branch>` details.** A prop explicitly set to `{undefined}` counts as
   absent. `<Branch>` uses its children as the fallback, and uses the `other` prop only when
   there are no children. The reserved props `branch name children other key ref` are never
   select keys. `<Currency>` without a literal `currency` prop produces a warning, not an
   error. Spread props on `<Branch>` are an error, because the keys cannot be known statically.
5. **Dictionary entries come from the dictionary file**, not from `d()` calls. `d("id")`
   calls with literal ids are only linted against the file (`unknown_dictionary_id`
   warning). Dynamic `d()` ids are allowed.
6. **Diagnostics have severities.** Only errors fail `extract` / `translate` (exit 1). The
   warnings are `missing_value`, `nested_t`, `empty_message`, `duplicate_id`, `missing_prop`,
   `unknown_dictionary_id` and `unknown_hash`. `validate --strict` also fails on warnings.
7. **Locales are standardized before they are validated.** Core's `isValidLocale` is strict
   (`en_us` → false), so the CLI runs `standardizeLocale` first, in both config and flags,
   and then validates the result. The spec gives `"en_us" -> "en-US"` as the intended
   standardization.
7a. **Other runtimes.** `@generic-translation/react-native` and `@generic-translation/tanstack-start` imports are treated
    exactly like `@generic-translation/react`. For `@generic-translation/node`: `msg("…", { context, id })` produces an entry
    (kind `msg`); `t(x)` with a non-literal identifier or member expression is *not* an error in
    files that import `@generic-translation/node` (it is assumed to be a `msg()` descriptor) or when `x` is a
    local `msg()` binding; `req.t` / `request.t` / `const { t } = req` / Hono `c.get("t")` are
    recognized only in files that import something (type-only imports count) from
    `@generic-translation/node`, because the middleware may be installed elsewhere and `.t` is too generic a
    name to extract everywhere; the first parameter of `withRequestLocale`'s callback is a `t`;
    `t.resolve("…")` is extracted; `tx()` never is.
7b. **Vue.** `.vue` files are parsed with `@vue/compiler-dom` (`parseMode: "sfc"`). Script
    blocks go through the Babel extractor with their positions preserved. In templates, `t` is
    every top-level `useGenericTranslation()` binding of `<script setup>`, `t` itself whenever a script
    imports from a Generic Translation module (the Options API `setup()` convention), and `$t`; shadowing by
    `v-for` / slot props is not tracked. `<T>` follows the `@generic-translation/vue` README's normative
    "Serialization" section. `<Branch>` keys end up in JavaScript object key order (integer-like
    keys first, ascending) because `serializeJsx` reads `Object.keys(branches)`; the runtime
    builds the same object. A `nested_t` warning is reported for `<T>` inside `<T>`, as for JSX.
    Templates with a non-HTML `lang` are skipped.

## Translate pipeline

8. **Exit codes** (the spec has none): 0 ok, 1 extraction/validation/other failure, 2 usage
   or config error, 3 auth (`unauthenticated` / `permission_missing`), 4 API/network
   error, 5 job failed, timed out, or left translations missing.
9. **Failed items fail the run.** Core's `waitForJob` resolves for failed jobs, so the CLI
   checks `status === "failed"` and `failed > 0` itself. It exits 5 unless
   `--ignore-errors` is passed, in which case it writes whatever succeeded.
10. **Branch.** `--branch` falls back to CI variables (`GITHUB_HEAD_REF`, `GITHUB_REF_NAME`,
    `CI_COMMIT_REF_NAME`, `VERCEL_GIT_COMMIT_REF`) and then to `git rev-parse --abbrev-ref
    HEAD`. If nothing is found, `branch` is omitted and the API default (`main`) applies.
11. **Output files contain only hashes currently found in source**, sorted, so stale
    strings drop out and diffs stay stable. `download --all` writes the project's full map.
12. **Self-healing lock.** After downloading, if the server lacks hashes the lock considered
    done (new branch, wiped project), the CLI submits them in one extra round.
13. **`--force`** both ignores the lock and sends `force: true` to `/entries`.
14. **Files.** The uploaded `fileName` is the source path relative to the config directory
    (e.g. `locales/en/common.json`). A file is re-uploaded only when its content hash or
    format changed, or when a locale was added. If a translated output was deleted locally,
    the CLI re-downloads it without uploading again. `files.*` also accepts an additive
    `exclude` array and format aliases (`yml`, `markdown`, `text`, `htm`, `xlf`, `xml`).

## `generic-translation.lock.json` format (spec only names the requirement)

```json
{
  "version": 1,
  "projectId": "prj_…",
  "entries": { "<hash>": { "source": "…", "context": "…", "id": "…", "locales": ["es", "fr"] } },
  "files": { "locales/en/common.json": { "format": "json", "contentHash": "…", "fileId": "fil_…", "locales": ["es"] } }
}
```

A lock with another `version` or another `projectId` is treated as empty. The alias
`current` is never written as the project id.

## Config

15. **Unknown top-level fields are rejected** (`$schema` is allowed), so typos surface. The
    default locale is removed from `locales` if it is listed there.
16. **`.env` lookup.** `GENERIC_TRANSLATION_*` variables are read from the shell, then `.env.local`, then
    `.env`, looking first in the config's directory and then in the cwd. The shell always
    wins.
17. **Credentials** live at `$GENERIC_TRANSLATION_CONFIG_DIR` or `$XDG_CONFIG_HOME/generic-translation` or
    `~/.config/generic-translation`, as `credentials.json` with mode 0600. Each record stores the token,
    base URL and email.

## Additive commands and flags

`lint` (alias of `validate`), `config` (alias of `configure`), `login --signup/--name`,
`extract --out`, `validate --strict`, `status --watch/--limit`, `download --job/--all`,
`api --query` with `:projectId` expansion, `--cwd`, `--api-url`, `--quiet`, `--no-color`.
`init` has `--framework`, `--create-project [name]`, `--org`, `--no-env`. For the `node` and
`react-native` frameworks, `init` suggests `locales/[locale].json` instead of
`public/_generic-translation/...`. Framework ids added beyond the spec: `tanstack-start`, `react-native`,
`vue` (also Nuxt). Server directories (`server`, `api`, `routes`, `src/server`) are added to
`src` when a Node server dependency is found. `init`'s next steps end with a "not on npm yet"
line controlled by `PREPUBLISH_NOTICE` in `src/notice.ts` (also returned as `notice` in
`--json`); set it to `null` after publishing.

## Response shapes

List endpoints are accepted either bare (`[...]`) or wrapped (`{ items | projects | keys |
jobs: [...] }`), and single records either bare or as `{ project: {...} }`. This guards
against small API shape differences. The deployed API returns bare shapes, as in the spec.

## Packaging

The unscoped npm name `generic-translation` is taken, so the package is **`@generic-translation/cli`** (bin `generic-translation`),
following SPEC.md Addendum 2 "Publishing convention". `files` is `dist`, `README.md`,
`LICENSE` (the action is consumed from GitHub, not npm). `@generic-translation/core` is bundled into `dist/`
through tsup `noExternal`, so it is a devDependency (`^0.1.0`) rather than a dependency.

## GitHub Action

The action runs `action/dist/cli.cjs`, an esbuild bundle (CommonJS, minified, Node 20) of the
CLI with all dependencies, including Babel's parser and `@vue/compiler-dom`, so it works
without npm. It is committed (`.gitignore` ignores `/dist` but not `action/dist`). Its banner
carries `generic-translation-action-build: <hash>` of `src/**` plus the version and dependency ranges, and
`test/action-bundle.test.ts` fails when it is stale. `cli-version` now defaults to `""` (use
the bundle); a non-empty value runs `npx @generic-translation/cli@<version>`. The API key permissions the
action needs are `translations:enqueue` and `project:read` (job status and downloads), plus
`files:read` / `files:write` for `files` and `translations:write` for publishing.

## Tooling

`pnpm-workspace.yaml` holds `allowBuilds: { esbuild: false }` and `overrides` that link
`@generic-translation/core` and `@generic-translation/react` to `../core` / `../react` for local development. It has no
`packages:` key: it is not a workspace. `@generic-translation/react` is a devDependency used only by the
parity test, which skips when `../react/dist` is absent; `test/node-parity.test.ts` imports
`../node/dist/index.js` directly and skips when it is absent.
