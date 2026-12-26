# DayBoard 1.3.27 — Two setup fixes

A small update that tidies up quitting and the setup steps on Home.

## Fixed

- **Quitting during a permission prompt.** If macOS was still asking for access to Reminders or
  Calendars, quitting DayBoard paused for a few seconds and then warned that changes were still
  saving. It now stops waiting for your answer, and still saves changes you’ve made (#339).
- **Setup steps on Home.** Turning off **Start at login** in Settings now updates Home’s setup
  steps right away. Before, that step could keep saying “Done” for up to a minute (#339).

## Updating

Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions? Email support@getdayboard.com.
