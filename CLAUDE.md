@AGENTS.md

## Claude Code

Everything in `AGENTS.md` applies. These notes cover what is specific to Claude Code sessions.

### Setup

- Node 24 is required (`engines`). The DayBoard cloud environment sets it up; elsewhere check `node -v` first (cloud images keep it in `/opt/node24/bin`).
- Cloud and project-thread sessions don't run repo SessionStart hooks. The DayBoard cloud environment installs the packages. If `node_modules` is missing or the lockfile changed, run these from the repo root:

  ```sh
  export PATH=/opt/node24/bin:$PATH
  npm ci --include=dev --ignore-scripts --prefer-offline
  node node_modules/electron/install.js
  npm run postinstall
  npm --prefix billing ci --include=dev --prefer-offline
  ```

- On Linux, `/verify` runs the offline CI checks and `npm run test:e2e:linux` builds the app and runs its E2E specs. Pass a spec name to run only that one.
- These need a Mac: `npm run build` and `npm run test:e2e` (they compile the Swift Reminders helper with `xcrun`), packaging, signing, and anything about the real menu bar, Dock, Keychain, Reminders or login item. CI's macOS jobs cover part of that on a pull request.

### Guardrail

The gates, house rules and verification steps live in `AGENTS.md` so Claude Code, Codex and Devin share one copy. `.claude/settings.json` blocks the common forms of the gated commands, and `.devin/config.json` mirrors those blocks for Devin. They are guardrails, not a substitute for asking.
