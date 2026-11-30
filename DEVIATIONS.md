# Deviations and clarifications (`loqua` CLI)

Nothing here contradicts SPEC.md's wire contracts. The message format, hash, HTTP routes,
`loqua.config.json` fields and the JSX serialization rules are all used exactly as specified.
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

## `loqua.lock.json` format (spec only names the requirement)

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
16. **`.env` lookup.** `LOQUA_*` variables are read from the shell, then `.env.local`, then
    `.env`, looking first in the config's directory and then in the cwd. The shell always
    wins.
17. **Credentials** live at `$LOQUA_CONFIG_DIR` or `$XDG_CONFIG_HOME/loqua` or
    `~/.config/loqua`, as `credentials.json` with mode 0600. Each record stores the token,
    base URL and email.

## Additive commands and flags

`lint` (alias of `validate`), `config` (alias of `configure`), `login --signup/--name`,
`extract --out`, `validate --strict`, `status --watch/--limit`, `download --job/--all`,
`api --query` with `:projectId` expansion, `--cwd`, `--api-url`, `--quiet`, `--no-color`.
`init` has `--framework`, `--create-project [name]`, `--org`, `--no-env`. For the `node`
framework, `init` suggests `locales/[locale].json` instead of `public/_loqua/...`.

## Response shapes

List endpoints are accepted either bare (`[...]`) or wrapped (`{ items | projects | keys |
jobs: [...] }`), and single records either bare or as `{ project: {...} }`. This guards
against small API shape differences. The deployed API returns bare shapes, as in the spec.

## Tooling

`pnpm-workspace.yaml` contains only `allowBuilds: { esbuild: false }`. It is required by
recent pnpm, and it is not a workspace. `@loqua/core` (`link:../core`) is bundled into
`dist/` through tsup `noExternal`. `@loqua/react` (`link:../react`) is a devDependency used
only by the parity test, which skips when `../react/dist` is absent.
