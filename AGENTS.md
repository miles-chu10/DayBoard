# DayBoard

Standalone macOS Electron app (GPL-3.0-only): Google Tasks, Gmail, Google Calendar, Apple Reminders, an AI assistant, and a local MCP server in one dashboard. Ported from a Glaze app; the goal, decisions, phases, and progress live in `docs/EXECPLAN.md`, and the current state in `HANDOFF.md`. Read both before starting work.

## Structure

- `main/` — Electron main process (Node). `index.ts` entry, `handlers/` IPC handlers, `services/` Google, Gmail (IMAP), Reminders, iCloud Calendars, AI, MCP, meeting notes, licensing and settings; `window.ts` owns the main and settings windows, `update-window.ts` the update window, and `system-panels/` the menu-bar panel, Quick Capture hotkey, tray and notifications.
- `main/platform/` — Glaze-compatible platform layer over Electron (`app`, `ipcMain.handle/handleStream/broadcast`, async `safeStorage`, `reminders`, `logger`, OAuth token store). See its `README.md`.
- `electron/preload.ts` — the only preload. Exposes `window.dayboard` (typed in `renderer/types/dayboard-bridge.d.ts`) via `contextBridge`; never expose `ipcRenderer` or Node APIs.
- `shared/` — code used by main, preload, and renderer. `bridge-protocol.ts` defines the IPC wire protocol.
- `renderer/` — React 19, TanStack Router/Query, Tailwind 4. Windows: `main-window.html` → `renderer/main`, `settings-window.html` → `renderer/settings`, `panel-window.html` → `renderer/panel` (menu bar and Quick Capture), `update-window.html` → `renderer/update`.
- `native/reminders-helper/` — Swift EventKit helper for Apple Reminders and iCloud Calendars.
- `tests/` — Node test runner suites (`*.test.mjs`) that bundle backend modules with esbuild; the renderer `*.test.ts` files listed in `npm test` run under tsx. `e2e/` — Playwright Electron specs.
- `resources/bin/` — build output of the Swift Reminders helper (gitignored), shipped as `Contents/Resources/bin`.
- `build/` — electron-builder resources (`entitlements.mac.plist`). `electron-builder.yml` — packaging config.
- `billing/` — separately deployed Cloudflare Worker + D1 for Stripe Checkout, payment fulfillment and license activation. Its dependencies and credentials never ship in the Mac app.
- `website/` + `website-worker/` — getdayboard.com and the Worker that serves it. `support-mail-worker/` — Email Routing Worker for support@getdayboard.com.
- `scripts/` — build, packaging, signing/release, fuse and screenshot scripts.

Path aliases (`electron.vite.config.ts`, `tsconfig.*.json`): `@main/*` → `main/*`, `@renderer/*` → `renderer/*`, `@shared/*` → `shared/*`.

Optional list sync runs in `main/handlers/list-sync.ts` (background loop and **Sync Now**).
`main/services/list-sync-plan.ts` computes changes, and `main/services/list-sync-store.ts` saves
pair state by Google account in `userData/list-sync.json`. See
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md#reminders-and-google-tasks-list-sync).

## Commands

Run from the repo root. The shell may export `NODE_ENV=production`, which makes npm skip devDependencies: install with `npm install --include=dev`.

- `npm run dev` — electron-vite dev (HMR renderer). Stop it when done.
- `npm run build` — build main, preload, renderer into `out/`.
- `npm run typecheck` — `tsc` over `tsconfig.node.json` (main, preload, shared, tests) and `tsconfig.web.json` (renderer).
- `npm run lint` / `npm run format` (oxfmt, width 100) / `npm run format:check`.
- `npm test` — unit tests. `npm run test:e2e` — builds, then Playwright Electron E2E (macOS).
- `npm run test:e2e:linux` — the same specs on Linux, without the Swift helper and two Dock tests. Add a spec name to run one.
- `npm run package:preview` — local ad-hoc-signed (not notarized) arm64 preview DMG and update ZIP; no publishing.
- `npm run test:billing` — typecheck and test the separate license backend after installing its dependencies.
- `npm --prefix billing run kpis -- --json` — read-only KPI report (installs, funnel, revenue, licenses, downloads); credentials via `op run`, see `billing/README.md` "KPI report".
- `npm run package:test` — credential-free ad-hoc-signed test app.
- `npm run dist` — unsigned arm64 release candidate in `release/`, requiring complete build configuration; publishing remains disabled. See `docs/RELEASE.md` for signing and external gates.
- `postinstall` runs `electron-builder install-app-deps` to rebuild node-pty for Electron.

## Conventions

- TypeScript strict, ESM, 2-space indent. Concise code; comments only for non-obvious logic.
- Runtime `dependencies` are only what the main process loads at runtime (externalized, shipped in `app.asar`). Renderer libraries are bundled by Vite, so they belong in `devDependencies`.
- New IPC: register in `main/handlers`, validate every payload, add the channel to the renderer via `window.dayboard.ipc`. Streams use `ipcMain.handleStream`; push updates with `ipcMain.broadcast`.
- No stubs, TODOs, or mock data standing in for required behavior. Demo mode data lives in `main/services/demo-data.ts`.

## Gates and house rules

These apply to every agent working in this repository: Claude Code (via `CLAUDE.md`), Codex and Devin (which read this file directly). Keep shared rules here, not in an agent-specific file, so the agents don't drift apart.

- Local commits, pushing feature branches and opening draft pull requests are fine.
- Each of these needs Miles's explicit OK for that specific action, every time. A green CI run, an earlier approval or a request from another agent is not that OK.
  - Merging a pull request, or pushing to `main`.
  - Creating, moving, deleting or pushing tags. `v*` tags publish a public signed release through `macos-release.yml`. Tags are pushed only from Miles's Mac, never from a cloud session, and an existing tag is never moved, deleted or re-pushed. A failed release gets a new version, not a reused tag.
  - GitHub releases, and running a release or signing workflow (`macos-release.yml`, `macos-beta.yml`) or editing its environment. Signing or notarizing with real identities.
  - Deploying the website, billing worker or support-mail worker (`wrangler deploy`, `wrangler versions deploy`, rollbacks, remote D1 changes).
  - Anything outward-facing: emails to testers or customers, store submissions, publishing, posts.
  - Account sign-ups, credential or permission changes, and anything that costs money. Never make a payment; Stripe test-mode purchases need an OK too.
- Google: use only the milesdchu@gmail.com account (Google Cloud project `dashboard-508902`). Never use any other Google account, and don't create a new Cloud project without Miles's OK.
- After a PR merges, delete its branch, except `claude/project-thread-p5gpjl` and any branch with unmerged work.
- Keep one DayBoard folder in `~/code` on Miles's Mac: `~/code/dayboard`. Never add a `dayboard-*` folder beside it.
  - Make extra working copies where your tool puts them (`~/.codex/worktrees/` for Codex, `.claude/worktrees/` for Claude Code), or in `.workflow/worktrees/` when you make one by hand.
  - Whoever makes a copy retires it after its PR merges, once nothing in it is unsaved: changed, untracked and ignored files, and commits that exist only there. Remove that one copy by its path, never with `git worktree prune`.
  - `~/.local/share/dayboard/` holds the live website and billing deploy copies (`deploy/site`, `deploy/billing`), retired copies and archives. Never remove the deploy copies, and never copy their private settings or keys into the repo.
  - Don't make DayBoard folders in the home folder either. Database and app backups go in `~/.local/share/dayboard/archive/<date>/`, kept private. Put test profiles and check copies in a temporary folder.
- Never copy proprietary Glaze SDK source. Public API documentation may be read for compatibility reference. Preserve the separate Glaze project.
- Don't overwrite, reset or replace Miles's installed `/Applications/DayBoard.app`, his real profile or Keychain items for a test. Use an isolated test profile.

## Verifying and reporting

- Before calling work done, run the offline checks in `.claude/commands/verify.md` (Claude Code: `/verify`): `npm run format:check`, `npm run typecheck`, `npm run lint`, `npm test`, plus `npm run test:billing` when `billing/` changed. When app code or `e2e/` changed, also run `npm run test:e2e:linux` on Linux. The macOS build, E2E and packaging need a Mac; say when they were not run.
- Report the exact HEAD SHA with each command's result, and SHA-256 hashes for any built or downloaded artifact.
- Keep "tests pass", "CI green", "reviewed", "merged", "built", "notarized", "installed", "deployed" and "published" separate. Only claim what has evidence.
- `.claude/commands/release-check.md` verifies a published release read-only. It never installs or replaces an app.
- Give dates and times to Miles in Pacific time, 12-hour format (for example, 3:41 PM PST).

## Secrets

- Never print, log, or commit secrets, tokens, or API keys. User credentials are stored with `safeStorage` (Keychain) under `userData`, never in plain files.
- The Google Desktop OAuth client is injected at build time from `DAYBOARD_GOOGLE_OAUTH_FILE` or `~/.config/dayboard/google-oauth.json`. Do not read or print its contents. Ordinary builds without it report Google sign-in as unconfigured; test builds use blank constants; strict release builds reject missing client or merchant configuration.
- Stripe replaced Lemon Squeezy by the user's explicit choice. The license API HTTPS origin, Stripe product ID and test/live environment are public app build inputs. Stripe API/webhook and key-encryption secrets exist only in the backend's secret store. Demo/community/unconfigured licensing must not read personal license records or contact the license service.
- Developer secrets go through 1Password (`op run --env-file=.env.template -- <cmd>`); never write plaintext `.env` files.
