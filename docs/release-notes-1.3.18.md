# DayBoard 1.3.18 — Sign in to AI subscriptions from Settings, and calendar fixes

DayBoard 1.3.18 lets you sign in to ChatGPT, Claude, Grok and Gemini subscriptions from
Settings → AI in your browser, finds notes from more Granola servers, and fixes a set of
calendar layout and editing problems.

## New

- **Sign in to subscription AI from Settings.** First install the provider's command-line tool:
  Claude Code, the Codex CLI for ChatGPT, xAI's Grok Build CLI, or Antigravity for Gemini. Until
  then its row in **Settings → AI** says **Not installed**. Once it is installed, the row has a
  **Sign in** button (**Sign in with ChatGPT** for ChatGPT). DayBoard starts the tool's own login,
  which opens your browser, and the row says **Finish in your browser…** with **Cancel**, plus
  **Open page** when the tool gives DayBoard its sign-in link. For Gemini, DayBoard opens Terminal
  running Antigravity instead: finish the Google sign-in there, then choose **Test**. DayBoard never
  reads or stores your account's tokens. The first-run AI step has the same button (#195).
- **Move around the Month grid with the arrow keys.** In the Calendar Month grid, Tab stops on
  one day instead of every day: ← and → move between days, ↑ and ↓ between weeks, Enter or Space
  selects, and Tab then reaches that day's events (#210).
- **Choose the language AI writes in.** **Settings → AI → Language → Reply language** is
  **Automatic** by default, or one of 17 languages. Briefings, summaries, triage, suggested
  tasks, reply drafts, the Assistant and Quick Capture then answer in that language. The app
  itself stays in English (#203).
- **Send tasks from email to Apple Reminders.** **Settings → Sources → Tasks from email go to**
  is **Google Tasks** by default, or **Apple Reminders**. It applies to Home's suggested tasks and
  to **Add task** on a mail row and in mail detail (#203).

## Changed

- **One list of AI providers.** Settings → AI no longer lists subscription accounts twice. Each
  subscription in the provider list shows **Signed in**, **Not signed in** or **Not installed**,
  with **Sign in** or **Test** beside it, and a signed-out tool now says so up front (#195).

## Fixed

- **Command-line AI tools installed with npm work when DayBoard opens from the Dock or Finder.**
  They could fail with `env: node: No such file or directory`, because DayBoard ran them without
  your login PATH (#195).
- **Meeting Notes finds more Granola servers.** DayBoard now recognizes a Granola MCP server that
  offers `search_meetings` instead of `list_meetings`, as Granola gives Claude, ChatGPT and similar
  clients, and fills the **Open in Granola** link from it. An incomplete list still never
  auto-matches a meeting (#200).
- **Long events show on every day they cover.** Month and Week no longer leave days blank for an
  event that started more than 62 days earlier (#209).
- **Back-to-back short meetings no longer overlap in Week.** Two 15-minute meetings in a row each
  keep their title readable, at Default and Compact density (#212).
- **A busy all-day row no longer hides the hour grid in Week.** The all-day row stops at a fixed
  height and scrolls (#214).
- **Month lists events in time order across time zones.** An event created in another time zone
  no longer sorts above an earlier one (#208).
- **Calendar Peek and the menu-bar Month move to today after midnight.** If DayBoard stays open
  overnight, they no longer stay on yesterday. A day or month you picked yourself stays put (#213).
- **Edit Google events that start and end at the same time.** Changing the title or location of
  such an event can be saved again. A new range that ends before or when it starts is still
  refused (#211).
- **The Mail summary card fits the side panel.** In narrow views, **Mark done** sits below the AI
  triage reason instead of squeezing it to a word per line (#215).
- **Past-due tasks show in the menu-bar Month.** An open task that is past due now shows on the
  day it was due, as a dot on the grid and in that day's list (#220).
- **Editing an event in the repeated daylight-saving hour keeps its times.** On the night clocks
  fall back, an event in the second 1 AM hour no longer shows an end before its start, and saving
  no longer moves the untouched start by an hour (#221).
- **Overnight events read clearly in Week.** The part after midnight says **Until 2:00 AM** (or
  **Continues**) instead of repeating the previous day's start time (#222).
- **Agenda task search ignores accents.** Searching "cafe" finds "Café supplies" (#223).
- **Mail follow-ups open archived messages.** Choosing a due follow-up on Home opens that email
  in Inbox even after it was archived or dropped out of the recent list (#224).

## Updating

- Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions: support@getdayboard.com.
