# DayBoard 1.3.20 — Snooze in plain words, Reminders and Google Tasks sync, and Drive files in briefings

DayBoard 1.3.20 lets you snooze an email until a time you type, keeps one Apple Reminders list
and one Google Tasks list in sync, and lets briefings and meeting prep look up related files on
your own MCP servers, such as Google Drive.

## New

- **Snooze an email until a time you type.** The Snooze menu (**S**) opens with a field: type
  "fri 3pm", "tomorrow evening", "dec 12", "12/24" or "in 2 hours", check the preview and press
  Enter. The preset choices stay below it. Times are read on your Mac (#253).
- **Sync one Reminders list with one Google Tasks list.** **Settings → Sources → Sync Reminders
  and Google Tasks** is off by default. Pick a Reminders list and a Google Tasks list, and DayBoard
  copies new open items across every few minutes, pairs items that already exist on both sides,
  and keeps completion, titles and due dates in step. The Agenda, Home and the menu bar show each
  pair once. It never copies deletes or recurring reminders, never changes notes, and leaves
  items with more than one same-titled match for you to link. Changing either list turns sync
  off until you turn it back on. No new Google permission is needed (#201, #259).
- **Related files in briefings and meeting prep.** **Settings → MCP → Use MCP tools in briefings
  and meeting prep** is off by default. When it's on, the daily briefing and meeting prep can
  search your enabled custom MCP servers, such as a Google Drive server, for related notes and
  files, and end with a **Sources** line naming the files they used. They use only tools a server
  marks read-only. Runs take longer (#255).

## Updating

- Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions: support@getdayboard.com.
