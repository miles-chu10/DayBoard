# DayBoard 1.3.22 — List sync follows your list changes

Two fixes for the optional sync between Apple Reminders and Google Tasks, both found while
testing it on real lists.

## Fixed

- **Switching lists.** When you choose a different Google Tasks or Reminders list to sync,
  DayBoard now lets go of the items it paired with the old list. They copy to the new list,
  and the “in sync” count covers only the lists you chose. Links you made yourself in the
  Agenda are kept (#297).
- **Finishing with an edit.** If you rename or re-date an item at the same time as you
  finish it, the new name and date now reach the other side as well. Before, only the
  completion copied, so the two sides kept different names after a reopen (#297).

## Updating

- Your data, sign-ins, trial and license stay where they are.
- List sync stays off until you turn it on in Settings → Sources.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions? Email support@getdayboard.com.
