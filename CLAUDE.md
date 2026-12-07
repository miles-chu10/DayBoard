@AGENTS.md

## Claude Code

Everything in `AGENTS.md` applies. These notes cover what is specific to Claude Code sessions.

### Setup

- Node 24 is required (`engines`). The DayBoard cloud environment installs it; elsewhere check `node -v` first.
- Cloud and project-thread sessions don't run repo SessionStart hooks. If `node_modules` is missing, run `npm ci --include=dev --ignore-scripts --prefer-offline`.
- `npm run build`, `npm run test:e2e`, packaging and the Reminders helper need macOS (`xcrun`). On Linux, the offline CI checks are the whole verification: `/verify` runs them.

### Guardrail

The gates, house rules and verification steps live in `AGENTS.md` so Claude Code, Codex and Devin share one copy. `.claude/settings.json` blocks the common forms of the gated commands, and `.devin/config.json` mirrors those blocks for Devin. They are guardrails, not a substitute for asking.
