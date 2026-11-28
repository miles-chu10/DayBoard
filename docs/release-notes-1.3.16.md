# DayBoard 1.3.16 — Google data stays out of AI training

DayBoard 1.3.16 sends your Google Calendar events and Google Tasks only to AI providers whose terms
say they don't train on API data, and stops offering them to outside AI tools through DayBoard's
MCP server.

## Changed

- **Google Calendar and Google Tasks go only to AI that doesn't train on them.** Briefings,
  priorities, the weekly review, the menu bar ask, meeting prep and the Assistant include your
  Google events and tasks only when you use an **OpenAI**, **Anthropic**, **xAI** or **Groq** API
  key, or **OpenRouter**. DayBoard now asks OpenRouter on every request not to route to providers
  that collect data (#189).
- **Other AI providers work without your Google items.** With a command-line AI tool (Claude Code,
  Codex, Antigravity, Grok), the Gemini API, Mistral or DeepSeek, DayBoard leaves Google events
  and tasks out and tells the model they were left out, so it won't say nothing is due. Meeting
  prep isn't available for Google Calendar events, and the Assistant can't mention them. Apple
  Reminders, Mac calendars and Gmail work as before (#189).
- **The consent screen and Settings → AI say what's shared.** Both now say whether Google
  Calendar and Google Tasks are shared with the provider you picked, and which providers include
  them (#189).
- **DayBoard's MCP server no longer offers Google Calendar or Google Tasks.** Outside AI tools
  connected to it can still read Mac calendars, Apple Reminders and Gmail. Google task tools are
  gone, and creating an event works only when **New events go to** is an iCloud calendar (#189).

## Updating

- If you use a command-line AI tool and want Google Calendar and Google Tasks in AI features, add
  an OpenAI, Anthropic, xAI, Groq or OpenRouter API key in **Settings → AI**.
- Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions: support@getdayboard.com.
