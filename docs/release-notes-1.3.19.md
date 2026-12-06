# DayBoard 1.3.19 — Notes saved on quit, Schedule fixes and an Electron security update

DayBoard 1.3.19 keeps checked-off items on the menu-bar day line, saves a Notes edit you typed
just before quitting, fixes several Calendar Schedule problems and updates Electron for Chromium
and V8 security fixes.

## New since 1.3.17

These two settings arrived in 1.3.18, but its in-app release notes left them out:

- **Choose the language AI writes in.** **Settings → AI → Language → Reply language** is
  **Automatic** by default, or one of 17 languages. Briefings, summaries, triage, suggested
  tasks, reply drafts, the Assistant and Quick Capture then answer in that language. The app
  itself stays in English (#203).
- **Send tasks from email to Apple Reminders.** **Settings → Sources → Tasks from email go to**
  is **Google Tasks** by default, or **Apple Reminders**. It applies to Home's suggested tasks and
  to **Add task** on a mail row and in mail detail (#203).

## Fixed

- **Checked-off items stay on the menu-bar day line.** With **Checked off today** on, a task or
  reminder you finish now stays on the day line instead of disappearing (#241).
- **Weekly Review dates finished items by your local day.** Something finished on a Pacific
  evening no longer shows as finished the next day (#241).
- **Notes edits typed just before quitting are saved.** An edit made in the last moment before you
  quit, or before an update restarts DayBoard, is saved instead of lost (#247).
- **Mail follow-ups recover sooner after a failed reply check.** If checking for a reply fails,
  DayBoard tries again within minutes instead of waiting an hour (#243).
- **Previous in Calendar Schedule goes back a full week or month.** On **This week** or **Rest of
  this month**, **Previous** now shows the whole previous week (Monday to Sunday) or month (#244).
- **Overnight events read clearly in Schedule and Agenda.** The part after midnight says
  **Until 1:30 AM** (or **Continues**), as Week already does (#246).
- **Past days in Schedule show their events.** A past day with ended events lists them instead of
  saying nothing is scheduled (#248).
- **Refresh in Weekly Review updates everything.** **Refresh** now updates the Overdue count,
  Slipped items and upcoming events, not only what you finished (#251).
- **Opening a task's details is lighter.** DayBoard loads calendar availability only when you
  choose **Plan** (#245).

## Security

- **Google data goes only to the AI provider that runs a request.** If you switch AI provider
  while the Assistant is answering, its Google Calendar and Google Tasks lookups follow the provider
  actually answering, and a request prepared for one provider isn't sent to another (#249).
- **Electron 44.12.1.** Brings Chromium and V8 security fixes and a fix for a possible hang on
  quit on macOS (#228).

## Updating

- Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions: support@getdayboard.com.
