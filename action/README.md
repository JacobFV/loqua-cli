# Generic Translation translate (GitHub Action)

> **Not on npm yet.** `@generic-translation/cli` and the other `@generic-translation/*` packages are not published to the npm registry yet. **This action does not need npm**: by default it runs `dist/cli.cjs`, a single-file build of the CLI with every dependency inlined that is committed next to `action.yml`. Only the optional `cli-version` input (which runs `npx @generic-translation/cli@<version>`) needs the published package.

Runs `generic-translation translate` in your repository and opens a pull request with any changed
locale files. If the pull request is already open, the action updates it. Because the CLI
uses `generic-translation.lock.json`, each run sends only new or changed strings.

The action is exercised on every change by
[`.github/workflows/action-e2e.yml`](../.github/workflows/action-e2e.yml), which runs it
against [`test-fixtures/action-app`](../test-fixtures/action-app) with the live Generic Translation API,
checks the translated files (valid JSON, non-English values, variables intact) and opens,
checks and closes a real pull request.

## Usage

```yaml
# .github/workflows/translate.yml
name: Translate
on:
  push:
    branches: [main]
  workflow_dispatch:

permissions:
  contents: write
  pull-requests: write

jobs:
  translate:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      - uses: generic-translation/generic-translation-cli/action@main
        with:
          api-key: ${{ secrets.GENERIC_TRANSLATION_API_KEY }}
          project-id: ${{ vars.GENERIC_TRANSLATION_PROJECT_ID }} # optional if generic-translation.config.json has projectId
```

Each push to `main` then translates new strings. The action commits the result to
`generic-translation/translations-main` and opens or updates a pull request into `main`.

Your repository may block Actions from creating pull requests (Settings → Actions →
General → "Allow GitHub Actions to create and approve pull requests"). In that case, enable
the setting or pass a personal access token as `github-token`.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `api-key` | required | Project API key. It needs `translations:enqueue` and `project:read`, plus `files:read` + `files:write` for `files` and `translations:write` to publish. |
| `project-id` | `""` | Project id. Optional when `generic-translation.config.json` has `projectId`. |
| `config` | `generic-translation.config.json` | Path to the config file. |
| `publish` | `""` | `true` / `false` to publish to the CDN after translating. Empty uses `publish` from the config. |
| `branch-prefix` | `generic-translation/translations-` | The pull request branch is this prefix plus the current branch name. |
| `locales` | `""` | Comma-separated target locales that override the config. |
| `args` | `""` | Extra `generic-translation translate` flags, e.g. `--ignore-errors --timeout 1200`. |
| `api-url` | `""` | API base URL. Empty uses the hosted API. |
| `cli-version` | `""` | Empty runs the bundled `dist/cli.cjs` (no npm). A version or dist-tag (`0.1.0`, `latest`) runs `npx @generic-translation/cli@<version>` instead. |
| `node-version` | `22` | Node.js version to set up. Empty uses the runner's Node. |
| `create-pr` | `true` | Set to `false` to leave the files in the workspace, e.g. to commit them yourself or upload them as an artifact. |
| `pr-title` / `commit-message` | `chore(i18n): update translations` | |
| `github-token` | `${{ github.token }}` | Token for pushing and opening the pull request. |

## Outputs

| Output | Description |
| --- | --- |
| `changed` | `"true"` when any file changed. |
| `pr-url`, `pr-number` | The pull request that was opened or updated. |
| `result` | The JSON document printed by `generic-translation translate --json`. |

## Notes

- Translations are stored under the branch being built (`github.head_ref || github.ref_name`). A
  translation run on a feature branch therefore does not overwrite `main`'s strings.
- Extraction errors fail the step with file:line:col messages (exit code 1). Pass
  `args: --ignore-errors` to skip broken messages instead.
- To check messages on every pull request without translating, run the bundled CLI in a
  separate job; it needs no install:

  ```yaml
  - uses: actions/checkout@v5
  - uses: actions/checkout@v5
    with: { repository: generic-translation/generic-translation-cli, path: .generic-translation-cli }
  - run: node .generic-translation-cli/action/dist/cli.cjs validate
  ```

  (or `npx generic-translation validate` when `@generic-translation/cli` is a devDependency of your project).
- `config` is relative to the repository root and the paths inside it are relative to the
  config file, so a monorepo can point the action at `apps/web/generic-translation.config.json`.
