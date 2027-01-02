# GitHub workflows

| Workflow               | File                | Runs on                                                                 |
| ---------------------- | ------------------- | ----------------------------------------------------------------------- |
| `CI`                   | `ci.yml`            | Pushes to `main`, pull requests, manual dispatch                        |
| `Packaging`            | `packaging.yml`     | Pushes to `main` and pull requests, with path filters; manual dispatch  |
| `macOS E2E`            | `macos-e2e.yml`     | Pull requests and merges that touch app or test files; manual dispatch  |
| `Signed macOS release` | `macos-release.yml` | Pushed `v*` tags (each tag needs Miles's approval)                      |
| `Signed macOS beta`    | `macos-beta.yml`    | Manual dispatch only                                                    |
| `Codex review`         | `codex-review.yml`  | Non-draft, same-repository pull requests by trusted collaborators       |
| `Claude Code`          | `claude.yml`        | `@claude` in an issue, comment or review by the owner or a collaborator |

`CI` has three kinds of job, all with Node 24 and no account credentials:

- **Format, types, lint and renderer tests** (Ubuntu): `npm ci --include=dev --ignore-scripts`, then
  `format:check`, `typecheck`, `lint` and `npm run test:renderer`.
- **Offline tests** (Ubuntu, two runners): half of `npm run test:main` each. Offline fixtures replace
  Electron and providers. With the job above, this is everything `npm test` runs.
- **Offline Stripe license service tests** (Ubuntu): `billing/` typecheck and tests.

`Packaging` has one job, **Beta app, DMG and ZIP configuration** (macOS 15): `npm run test:packaging`
with a synthetic client, checking that existing build artifacts are left untouched. It retries only
when a GitHub download answers 5xx. It is skipped when a change touches only `website/`,
`website-worker/`, `billing/`, `support-mail-worker/`, `.claude/`, `.devin/`, root Markdown files or
`docs/` (except `docs/release-notes-*.md`, which the app bundles).

`macOS E2E` runs the Playwright Electron suite. A pull request that changes `main/`, `renderer/`,
`shared/`, `electron/`, `native/`, `e2e/`, the HTML entry points, `package.json`, the lockfile or the
Vite and Playwright configs runs:

- every spec on Linux, split across four Ubuntu runners, except the few tests with `@mac` in their
  title, which need a Mac;
- `system-panels`, `macos-shell` and `smoke` on macOS 15, for the menu bar, focus, native windows and
  startup;
- **Packaged app first run** on macOS 15.

A merge to `main` that changes the same paths runs the full suite, split across two Macs, on the same
macOS 15 image as the release workflow's test step, without its environment or secrets, so macOS-only
timing failures show up before a tag. Start the workflow by hand to run the full Mac suite on a branch first.

`Signed macOS release` and `Signed macOS beta` build, sign, notarize and verify the app; see
[`AUTOMATED_RELEASES.md`](AUTOMATED_RELEASES.md) and [`RELEASE.md`](RELEASE.md). The beta workflow
is an updates-off, licensing-off signing dry run that uploads a workflow artifact and publishes
nothing.

`Codex review` reviews non-draft, same-repository pull requests by trusted
collaborators. It reads the diff with the base branch's prompt and instructions,
uses a read-only sandbox, and drops runner privileges. A separate job posts or
updates one PR comment without receiving the OpenAI key. It does not merge,
deploy, edit source, or review forks. The action additionally checks the triggering
actor's repository write permission.

Activation requires the Actions repository secret `OPENAI_API_KEY` and repository
variable `CODEX_REVIEW_ENABLED=true`. Keep that variable unset or `false` until the
key is configured. Reviews consume the selected OpenAI project's API usage.
Disable new reviews by setting the variable to `false`.

Reference: [official Codex GitHub Action guidance](https://developers.openai.com/codex/github-action).

`Claude Code` answers `@claude` mentions in issues, issue and PR comments and PR reviews. Because
the repository is public, only the owner, members and collaborators can start it.
