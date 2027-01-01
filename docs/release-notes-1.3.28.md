# DayBoard 1.3.28 — A briefing that knows what you want

Your saved preferences now shape the daily briefing and meeting prep, and the briefing reads more of
the emails that matter. This update also fixes a few errors with unusual text.

## New

- **Memories shape your briefing and meeting prep.** Preferences you save in **Settings → AI →
  Memory** now apply to both, not only to the Assistant and reply drafts. Try “Always include the
  numbers from the daily sales report” or “Keep my briefing to three bullets.”
- **The briefing reads more of your important emails.** It used to see one short preview line of
  each. It now reads up to five of your latest 15 in more depth: the ones that need a reply, then
  unread ones that triage hasn’t sorted as ignorable.

## Changed

- **More email text goes to your AI provider.** For those five emails, the briefing now sends up to
  1,200 characters of each to the AI provider you chose. For the rest it sends the sender, subject
  and a short preview, as before. To stop it, turn off the daily briefing in **Settings → AI**.

## Fixed

- **Mail that wouldn’t load.** One email with an invalid character code could stop your whole mail
  list from loading. DayBoard now shows a � in its place (#344). Granola notes had the same problem.
- **Garbled text from AI apps.** Emoji and non-English text that a connected AI app sent to DayBoard
  could sometimes be saved garbled (#344).
- **Full disk.** DayBoard no longer shows an error when it can’t write to its log file (#344).
- **Security updates.** Two libraries DayBoard includes, hono (#325) and js-yaml, now have their latest
  security fixes.

## Updating

Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions? Email support@getdayboard.com.
