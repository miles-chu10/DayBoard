# DayBoard 1.3.30 — Google data kept from more AI tools

DayBoard sends your Google Calendar and Google Tasks only to AI providers whose terms say they don’t
train on API data. Some paths didn’t follow that rule, and this update fixes them. Planning a task
also uses the calendar you chose, and quitting during an update no longer loses a failed email.

## Changed

- **Claude Code and Codex no longer see reminders synced from Google Tasks.** If you sync a
  Reminders list with Google Tasks, reminders that came from Google Tasks now count as Google data,
  and so does every reminder that was already synced before this update. A reminder you wrote
  yourself counts once sync matches it with a Google task or updates it from one. All of these go only to an
  **OpenAI**, **Anthropic**, **xAI**, **Groq** or **OpenRouter** API key. Other AI providers, and AI
  tools connected through DayBoard’s MCP server, are told they were left out. Your reminders look and
  work the same in DayBoard (#364).
- **Items you add from an Assistant answer may be held back too.** A reminder or iCloud event added
  from an answer by one of those five providers, or from any answer you got before this update, counts
  as Google data, even if the answer used nothing from Google. You can’t change that for a single
  item. An iCloud event you plan from a Google task counts too, even if you rename it (#364, #366).
- **Plan uses your chosen calendar.** Planning a task now adds the event to the calendar in
  **Settings → Sources → New events go to**, which can be an iCloud calendar, so you no longer need
  Google to plan. The preview names the calendar before you create the event. If Google Calendar
  access is lost partway and DayBoard can’t tell whether the event was added, it asks you to
  reconnect or choose another time instead of adding it twice (#360, #366).

## Fixed

- **Google items sent to AI providers that shouldn’t get them.** From 1.3.17 to 1.3.29, three parts
  of DayBoard could send Google Calendar events and Google Tasks to Claude Code, Codex and other
  command-line AI tools, or to a Gemini, Mistral or DeepSeek API key: **Ask Assistant** in a task’s
  details, a chat you moved from one provider to another, and follow-up questions in the menu bar
  (#361).
- **Copies of Google items.** Those providers could also get copies, such as synced reminders. AI
  tools connected through MCP could read those and notes saved from chats. DayBoard now keeps track
  of these copies and holds them back (#364).
- **A failed email lost when quitting.** If an email failed to send after you clicked **Install and
  Relaunch**, pressing Command-Q before the update installed could quit without asking. DayBoard now
  asks about that email first (#359).

## Good to know

- If you continue an older chat with a provider that doesn’t get Google data, it won’t see the
  earlier messages. You still will.
- DayBoard can’t recognize reminders and events that you added from an Assistant answer before this
  update, or copies left in a list you stopped syncing. Claude Code, Codex and the others can still
  see those.

## Updating

From 1.3.29, one click on **Install and Relaunch** is enough. From 1.3.28 or earlier, you may need
to click it once more when the download finishes.

Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions? Email support@getdayboard.com.
