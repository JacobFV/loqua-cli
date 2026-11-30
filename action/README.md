# Loqua translate (GitHub Action)

> **Not on npm yet.** The `@loqua/*` packages and the `loqua` CLI are not published to the npm registry, so the `npm install` / `npx loqua` commands below will not work as written until they are. For now, clone [JacobFV/loqua](https://github.com/JacobFV/loqua) with `--recurse-submodules`, run `pnpm run bootstrap`, and link the packages (`pnpm add link:/path/to/loqua/packages/react`) or run the CLI with `node /path/to/loqua/packages/cli/dist/cli.js`.

Runs `loqua translate` in your repository and opens a pull request with any changed
locale files. If the pull request is already open, the action updates it. Because the CLI
uses `loqua.lock.json`, each run sends only new or changed strings.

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
      - uses: actions/checkout@v4
      - uses: JacobFV/loqua-cli/action@main
        with:
          api-key: ${{ secrets.LOQUA_API_KEY }}
          project-id: ${{ vars.LOQUA_PROJECT_ID }} # optional if loqua.config.json has projectId
```

Each push to `main` then translates new strings. The action commits the result to
`loqua/translations-main` and opens or updates a pull request into `main`.

Your repository may block Actions from creating pull requests (Settings → Actions →
General → "Allow GitHub Actions to create and approve pull requests"). In that case, enable
the setting or pass a personal access token as `github-token`.

## Inputs

| Input | Default | Description |
| --- | --- | --- |
| `api-key` | required | Project API key. It needs `translations:enqueue`, plus `translations:write` to publish and `files:write` for `files`. |
| `project-id` | `""` | Project id. Optional when `loqua.config.json` has `projectId`. |
| `config` | `loqua.config.json` | Path to the config file. |
| `publish` | `""` | `true` / `false` to publish to the CDN after translating. Empty uses `publish` from the config. |
| `branch-prefix` | `loqua/translations-` | The pull request branch is this prefix plus the current branch name. |
| `locales` | `""` | Comma-separated target locales that override the config. |
| `args` | `""` | Extra `loqua translate` flags, e.g. `--ignore-errors --timeout 1200`. |
| `api-url` | `""` | API base URL. Empty uses the hosted API. |
| `cli-version` | `latest` | Version of the `loqua` npm package. |
| `node-version` | `20` | Node.js version to set up. Empty uses the runner's Node. |
| `create-pr` | `true` | Set to `false` to leave the files in the workspace, e.g. to commit them yourself or upload them as an artifact. |
| `pr-title` / `commit-message` | `chore(i18n): update translations` | |
| `github-token` | `${{ github.token }}` | Token for pushing and opening the pull request. |

## Outputs

| Output | Description |
| --- | --- |
| `changed` | `"true"` when any file changed. |
| `pr-url`, `pr-number` | The pull request that was opened or updated. |
| `result` | The JSON document printed by `loqua translate --json`. |

## Notes

- Translations are stored under the branch being built (`github.head_ref || github.ref_name`). A
  translation run on a feature branch therefore does not overwrite `main`'s strings.
- Extraction errors fail the step with file:line:col messages (exit code 1). Pass
  `args: --ignore-errors` to skip broken messages instead.
- To check messages on every pull request without translating, run `npx loqua validate`
  in a separate job.
