# DayBoard 1.3.27 — Setup, mail and text fixes

A small update that tidies up quitting and the setup steps on Home, and fixes a few errors with
unusual text.

## Fixed

- **Quitting during a permission prompt.** If macOS was still asking for access to Reminders or
  Calendars, quitting DayBoard paused for a few seconds and then warned that changes were still
  saving. It now stops waiting for your answer, and still saves changes you’ve made (#339).
- **Setup steps on Home.** Turning off **Start at login** in Settings now updates Home’s setup
  steps right away. Before, that step could keep saying “Done” for up to a minute (#339).
- **Mail that wouldn’t load.** One email with an invalid character code could stop your whole mail
  list from loading. DayBoard now shows a � in its place (#344). Granola notes had the same problem.
- **Garbled text from AI apps.** Emoji and non-English text that a connected AI app sent to DayBoard
  could sometimes be saved garbled (#344).
- **Full disk.** DayBoard no longer shows an error when it can’t write to its log file (#344).

## Updating

Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions? Email support@getdayboard.com.
