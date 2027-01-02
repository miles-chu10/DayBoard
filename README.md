<p align="center">
  <img src="brand/dayboard-icon-1024.png" width="96" alt="DayBoard app icon">
</p>

<h1 align="center">DayBoard</h1>

<p align="center"><strong>Your day, in one place.</strong></p>

<p align="center">
  Google Tasks, Apple Reminders, Gmail, and Google Calendar together on your Mac.
</p>

<p align="center">
  <a href="https://getdayboard.com">Website</a> ·
  <a href="https://getdayboard.com/download">Download</a> ·
  <a href="#getting-started">Getting started</a> ·
  <a href="#development">Development</a> ·
  <a href="LICENSE">GPL-3.0-only</a>
</p>

[![DayBoard 1.3.29 Home: Up next meeting, Agenda, Suggested and Needs you, using fictional demo data](docs/screenshots/light-home.png)](https://getdayboard.com)

DayBoard brings your tasks, reminders, calendar, and inbox into a standalone macOS app. Home shows
what needs your attention, suggested tasks, meetings and your to-dos for today or this week. Open
the optional Assistant beside any page, keep your work in tabs, and save useful conversations as
Markdown notes.

> **DayBoard 1.3.30** ([release](https://github.com/miles-chu10/DayBoard/releases/tag/v1.3.30))
> is free for **macOS 14+ on Apple Silicon**. AI features need DayBoard Pro, $9 once,
> after a 14-day free trial ([pricing](https://getdayboard.com/pricing)). The app and its
> disk image are signed with an Apple Developer ID, notarized by Apple and stapled. DayBoard
> updates itself from GitHub releases in the background and installs on restart or quit. See
> [what changed in 1.3.30](docs/release-notes-1.3.30.md).
> Google verified DayBoard's access to Google Calendar and Google Tasks on December 1, 2026.

## What you can do

| View or feature               | What it brings together                                                                                                                                             |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Home**                      | Needs you, tasks suggested from mail, meetings and your tasks for today or this week.                                                                               |
| **Agenda**                    | Today or the next 7 days of tasks, reminders, and events, with overdue items, search, source filters, and a daily brief.                                            |
| **Calendar**                  | Google Calendar and iCloud Calendars in week and month views, with editing for titles, descriptions, times, and locations.                                          |
| **Tasks & Reminders**         | Create, complete, edit and delete items in either source. Link duplicates or turn on two-way sync for one list from each source.                                    |
| **Inbox & Subscriptions**     | Triage, compose and send with Undo, snooze in your own words, set follow-up reminders, and manage newsletters.                                                      |
| **Assistant beside any page** | Open with ⌥⌘J for help with the current item; ⌥⌘K opens a calendar peek in the same pane. Search and continue saved conversations.                                  |
| **Menu bar & Quick Capture**  | Today's day line in the menu bar, editable in place; Quick Capture adds a task, reminder or event from any app with a global shortcut.                              |
| **Meetings**                  | An Up Next card, optional alerts before meetings, and meeting notes from Granola through its MCP server.                                                            |
| **Notes**                     | Local Markdown notes with live preview, searchable with ⌘K. Save an Assistant chat as a note.                                                                       |
| **Navigation**                | ⌘K searches items and runs actions; tabs remember separate views. Reorder or hide sidebar entries, and press ? for shortcuts.                                       |
| **Memory & activity**         | Manage optional preferences, confirm suggested memories, and inspect local AI usage and MCP tool activity.                                                          |
| **Appearance & preferences**  | Light and dark themes, accent and source colors, compact density, three detail layouts, launch view, auto-refresh, Start at login, and Settings search across tabs. |

## Getting started

The current packaged app requires **an Apple Silicon Mac running macOS 14 or later**.

1. **Download DayBoard 1.3.30** from its
   [GitHub release](https://github.com/miles-chu10/DayBoard/releases/tag/v1.3.30) or
   [getdayboard.com](https://getdayboard.com) and follow the
   [install guide](https://getdayboard.com/beta), or [build from source](#development).
   [SHA256SUMS.txt](https://github.com/miles-chu10/DayBoard/releases/download/v1.3.30/SHA256SUMS.txt)
   lists the download checksums. If you have beta 11 or earlier, install the current version over
   it once; your DayBoard data stays in place.
2. **Connect your sources.** On first launch, a short welcome starts with Apple Reminders and
   iCloud Calendars, then offers signing in with Google for Tasks and Calendar and connecting Gmail
   with an app password from your Google account. Skip anything and finish it later from the setup
   steps on Home or in **Settings → Sources**; **Help → Welcome to DayBoard…** shows the welcome again.
3. **Choose your AI provider**, if you want AI features, in the welcome or **Settings → AI**. Each
   AI feature can be turned off.

Google sign-in uses the app's desktop OAuth configuration. People using a configured build do not
need to create a Google Cloud project. Source builds need their own client configuration; see
[Google configuration](#google-configuration).

### How changes and linked items work

By default, DayBoard writes changes back to the source you edit and does not copy tasks between
Google Tasks and Apple Reminders.
Suggested tasks and **Add task** on an email go to Google Tasks unless **Settings → Sources → Tasks
from email go to** is set to Apple Reminders.

When item details show a **Possible duplicate**, choose **Link** to combine its Agenda row or
**Dismiss** to keep the items separate.

- Linked items appear once, with their source/list chips and a link icon. DayBoard displays the most
  specific deadline; Google Tasks wins ties.
- Completing a linked group in DayBoard updates its available, incomplete members, including chains
  of links. Source filters only change what is shown. Partial failures are reported, and **Undo**
  restores only changes that succeeded.
- Links are saved locally per Google account and survive restarts, renamed titles, and temporarily
  unavailable partners. **Unlink** removes the association without deleting either source item.
- Linking alone doesn't mirror edits, including changes made outside DayBoard. Deleting a linked
  item affects only the selected source item and asks for confirmation.

Recurring Apple Reminders cannot currently be edited or deleted one occurrence at a time. Undo is
unavailable when completing a recurring reminder advances it. Calendar edits and deletions affect
the selected occurrence, never the whole series.

### Sync one Reminders list with one Google Tasks list

With Google signed in and full Reminders access, go to **Settings → Sources → Sync Reminders and
Google Tasks**, choose one list from each source, and turn on **Sync these lists**. It's off by
default, free to use, and unavailable in demo mode. Sync runs every few minutes while DayBoard is
open, or on demand when you click **Sync Now**. Changing either list turns sync off; turn it back
on once both selections are correct. Starting in 1.3.22, items paired with the old list copy to the
new one, and links you made yourself are kept.

DayBoard adopts existing links, including those with recently completed items, and pairs open
items that match uniquely by title and due date. If there are multiple possible matches, link the
items manually; DayBoard won't pair or copy them automatically. Other eligible open items can be
copied across, up to 200 open items per destination list.

Starting in 1.3.21, if the destination list is full, DayBoard saves the deferred
reopen across restarts. Sync looks up the original pair in the selected lists even after an item
ages out of the 14-day completed history. When there's room, sync reopens the same item once if
the reopen hasn't been canceled and the link still exists. If DayBoard can't find the original
pair in the selected lists, it reports the problem in **Settings → Sources**.

Paired items appear once in Agenda, Home, and the menu bar. Completion and reopening sync both
ways, as do title and due-date edits (starting in 1.3.22, also an edit made while finishing an
item). If the same field changes on both sides before
sync, the Reminders value wins. Notes are included when creating a copy and left untouched on
existing items. Moving a reminder to a different date keeps its time of day and time zone, or its
floating time (a time without a time zone).

Recurring reminders are skipped, and deletions don't cross over. **Unlink** stops sync for that
pair without deleting either item. Turning sync off leaves existing copies and links in place.

### Optional AI and MCP

AI uses a provider you explicitly select and configure in **Settings → AI**: a subscription account
(Claude through [Claude Code](https://claude.com/claude-code), ChatGPT through
[Codex CLI](https://github.com/openai/codex), Google AI through the Antigravity CLI, or SuperGrok/X
through xAI's Grok Build CLI), signed in through your browser with no API key, or an API key for
OpenAI, Anthropic, Google, xAI, Mistral, DeepSeek, Groq, or OpenRouter. Provider access and AI usage
are separate from an app purchase.

In 1.3.25 and later, first-run setup and **Settings → AI** offer **ChatGPT via Codex** with the
[Codex installation guide](https://learn.chatgpt.com/docs/codex/cli), browser sign-in, and **Check
again**, refreshing models and account state across windows. DayBoard checks the ChatGPT login
locally through the installed Codex CLI without sending a prompt, and rechecks with the same
executable and credential store before sending a request; if Codex reports an API key or DayBoard
cannot verify the login, the request stops (choose **OpenAI API** separately for API billing).
Settings also supports search across tabs (Return opens the first match; Escape clears and returns
focus).

Google Calendar and Google Tasks data is sent only to providers whose terms say they don't train on
API data: an OpenAI, Anthropic, xAI, Groq, or OpenRouter API key (OpenRouter requests are limited to
providers that don't collect data). With any other provider, AI features see your iCloud Calendars
and Apple Reminders but leave Google Calendar and Google Tasks out. From 1.3.30 they also leave out
DayBoard's copies of Google items, such as reminders synced from Google Tasks, and so does the MCP
server below.

**Settings → AI → Language → Reply language** is Automatic by default. Choose one of 17 languages
and briefings, summaries, suggested tasks, reply drafts, Quick Capture's AI parsing and the
Assistant write in it, whatever language your email is in. DayBoard's own interface stays in
English.

Assistant conversations are saved locally per account, with separate demo history. **New chat** keeps
the previous conversation; **Import Previous Chat** preserves the conversation retained by an older
version.

Memory preferences stay on your Mac and are included in Assistant requests and reply drafts when
memory is enabled. Starting in DayBoard 1.3.28 they also shape daily briefings and meeting prep, so
you can ask for what you want covered, such as "Always include the numbers from the daily sales
report". A preference suggested from an edited reply is saved only after you choose **Remember**.
The activity log records tool names and outcomes, not tool contents. Usage shows
DayBoard's recorded requests and tokens; it does not show your provider's subscription limits.

DayBoard also includes an optional local **MCP server** so compatible clients can use its sources
while the app runs. Enable it in **Settings → MCP Servers**. It is off by default, requires an access
key, and stays read-only unless you explicitly enable changes.

Starting in DayBoard 1.3.28, the daily briefing reads up to five of your latest 15 emails beyond
their preview: the ones that need a reply, then unread ones that triage hasn't sorted as ignorable. It sends up to
1,200 characters of each to your AI provider. For the others it sends the sender, subject and a short
preview, as before.

Since DayBoard 1.3.20, you can also use your own MCP servers, such as a Google Drive server, in daily
briefings and meeting prep. In **Settings → MCP Servers**, enable your custom server and turn on
**Use MCP tools in briefings and meeting prep**. The switch starts off and stays off in demo mode.
These runs can only call tools the server marks read-only. API providers, Claude Code, and Codex
support the tools; the Antigravity (Gemini) and Grok Build CLIs do not. Quick Capture, reply drafts,
and triage are unchanged.

## Screenshots

Every screenshot uses built-in **fictional demo data**. Expand either gallery to explore the views.

<details>
<summary>Light theme — Home, Ask, Agenda, Calendar, Tasks, Reminders, Inbox, Assistant, and Settings</summary>

<table>
<tr><td width="50%"><img src="docs/screenshots/light-home.png" alt="Home with Up next meeting, Agenda, Suggested and Needs you (light theme)"><br><sub>Home</sub></td><td width="50%"><img src="docs/screenshots/light-ask.png" alt="Home with the docked Assistant (light theme)"><br><sub>Ask beside any page</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/light-agenda.png" alt="Agenda (light theme)"><br><sub>Agenda</sub></td><td width="50%"><img src="docs/screenshots/light-calendar-week.png" alt="Calendar — week (light theme)"><br><sub>Calendar — week</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/light-calendar-month.png" alt="Calendar — month (light theme)"><br><sub>Calendar — month</sub></td><td width="50%"><img src="docs/screenshots/light-tasks.png" alt="Tasks (light theme)"><br><sub>Tasks</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/light-reminders.png" alt="Reminders (light theme)"><br><sub>Reminders</sub></td><td width="50%"><img src="docs/screenshots/light-mail.png" alt="Inbox with email details (light theme)"><br><sub>Inbox with email details</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/light-assistant.png" alt="Assistant (light theme)"><br><sub>Assistant</sub></td><td width="50%"><img src="docs/screenshots/light-settings.png" alt="Settings (light theme)"><br><sub>Settings</sub></td></tr>
</table>

</details>

<details>
<summary>Dark theme — Home, Ask, Agenda, Calendar, Tasks, Reminders, Inbox, Assistant, and Settings</summary>

<table>
<tr><td width="50%"><img src="docs/screenshots/dark-home.png" alt="Home with Up next meeting, Agenda, Suggested and Needs you (dark theme)"><br><sub>Home</sub></td><td width="50%"><img src="docs/screenshots/dark-ask.png" alt="Home with the docked Assistant (dark theme)"><br><sub>Ask beside any page</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/dark-agenda.png" alt="Agenda (dark theme)"><br><sub>Agenda</sub></td><td width="50%"><img src="docs/screenshots/dark-calendar-week.png" alt="Calendar — week (dark theme)"><br><sub>Calendar — week</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/dark-calendar-month.png" alt="Calendar — month (dark theme)"><br><sub>Calendar — month</sub></td><td width="50%"><img src="docs/screenshots/dark-tasks.png" alt="Tasks (dark theme)"><br><sub>Tasks</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/dark-reminders.png" alt="Reminders (dark theme)"><br><sub>Reminders</sub></td><td width="50%"><img src="docs/screenshots/dark-mail.png" alt="Inbox with email details (dark theme)"><br><sub>Inbox with email details</sub></td></tr>
<tr><td width="50%"><img src="docs/screenshots/dark-assistant.png" alt="Assistant (dark theme)"><br><sub>Assistant</sub></td><td width="50%"><img src="docs/screenshots/dark-settings.png" alt="Settings (dark theme)"><br><sub>Settings</sub></td></tr>
</table>

</details>

## Development

DayBoard is built with **Electron, TypeScript, React, and a Swift EventKit helper**. It runs standalone,
without a Glaze installation. Development requires **Node.js 24+**, macOS, and the **Xcode command line
tools** for the native helper.

```sh
git clone https://github.com/miles-chu10/dayboard.git
cd dayboard
npm ci --include=dev
npm run dev
```

`npm run dev` builds the native Reminders helper, then starts Electron and Vite.

### Google configuration

For Google integration, supply your own **Desktop OAuth client** through
`DAYBOARD_GOOGLE_OAUTH_FILE` or `~/.config/dayboard/google-oauth.json`. Keep the configuration outside
the repository and never commit it. Ordinary builds remain usable without it, with Google sign-in
shown as unavailable; strict release builds reject missing configuration.

See the [release guide](docs/RELEASE.md#required-commercial-configuration) for the configuration
format and build inputs. Apple Reminders uses the bundled Swift helper and requests permission when
you connect that source.

### Commands

| Command                   | Purpose                                                                              |
| ------------------------- | ------------------------------------------------------------------------------------ |
| `npm run dev`             | Start the app with renderer hot reload.                                              |
| `npm run build`           | Compile the native helper, app, and third-party notices.                             |
| `npm test`                | Run offline unit and native fixtures.                                                |
| `npm run format:check`    | Check formatting; use `npm run format` to apply it.                                  |
| `npm run typecheck`       | Check the main/preload and renderer TypeScript projects.                             |
| `npm run lint`            | Run ESLint.                                                                          |
| `npm run test:e2e`        | Build a credential-free app and run isolated Electron tests.                         |
| `npm run test:e2e:linux`  | Run those tests on Linux, without the native helper and two Dock tests.              |
| `npm run screenshots`     | Regenerate both screenshot galleries from a disposable demo profile.                 |
| `npm run package:preview` | Create a local ad-hoc-signed DMG and update ZIP, without notarization or publishing. |

GitHub CI runs formatting, type checking, lint, offline app tests, a macOS packaging check, and
separate billing tests on pull requests and pushes to `main`. Pull requests that touch the app also
run the full Electron E2E suite on macOS. See [GitHub workflows](docs/github-workflows.md).

### Repository layout

| Path                                                            | Responsibility                                          |
| --------------------------------------------------------------- | ------------------------------------------------------- |
| [`main/`](main/)                                                | Backend services and Electron lifecycle.                |
| [`main/platform/`](main/platform/)                              | Native platform boundaries.                             |
| [`electron/preload.ts`](electron/preload.ts)                    | Sandboxed bridge between the renderer and main process. |
| [`renderer/`](renderer/)                                        | React UI for the dashboard and Settings.                |
| [`native/reminders-helper/`](native/reminders-helper/)          | Swift EventKit integration for Apple Reminders.         |
| [`shared/`](shared/)                                            | Shared types and IPC protocol.                          |
| [`tests/`](tests/) and [`e2e/`](e2e/)                           | Offline fixtures and isolated Electron tests.           |
| [`billing/`](billing/)                                          | Separate Stripe Checkout and license service.           |
| [`website/`](website/) and [`website-worker/`](website-worker/) | Product site and site hosting.                          |
| [`support-mail-worker/`](support-mail-worker/)                  | Mail handling for support@getdayboard.com.              |
| [`scripts/`](scripts/)                                          | Build, packaging, release and screenshot scripts.       |
| [`brand/`](brand/)                                              | App icon sources and regeneration instructions.         |

### Demo and test isolation

Automated UI tests use disposable profiles and fictional data. Demo settings, appearance, and chat
history are separate; AI replies are local samples. Live source writes, authentication changes,
licensing changes, external service links, and MCP access are blocked. Editors can be previewed
without saving. Artifacts stay in ignored directories. **Never use a personal profile for automated
UI tests.**

## License and builds

The source is licensed under [GPL-3.0-only](LICENSE). You can build and modify it under that license.
For a community build with the official purchase gate disabled:

```sh
DAYBOARD_LICENSE=off npm run build
```

This setting is embedded at build time; changing a user's runtime environment does not change it.
Strict official-release packaging rejects community mode.

Configured official builds are free except for AI. **DayBoard Pro** ($9, once) unlocks the AI
assistant, AI actions, transcription and Quick Capture's AI parsing; tasks, reminders, calendar,
mail, linked duplicates, manual Quick Capture and settings stay free. AI has a **14-day trial** that starts the first time you use it.
License activation is in Settings, with a **30-day offline validation grace period**. Demo and
unconfigured preview builds do not open the personal license store or make licensing requests.
**AI model usage is not included in the purchase**: AI runs on your own provider account.

Payments use Stripe-hosted Checkout and the separate service in [`billing/`](billing/). Customers
get a DayBoard key on the authenticated receipt page, and by email where the service's license key
email is configured, and activate it in Settings. Stripe and
webhook secrets remain in the backend; the app embeds only public service/product configuration.

`npm run dist` requires complete Google and live license-service configuration and does not publish.
Developer ID signing, notarization, merchant verification, and update installation must pass the
[release gates](docs/RELEASE.md#verification-gates) before public distribution.

## Project documentation

- [Architecture](docs/ARCHITECTURE.md) — desktop components, web services, and release delivery.
- [Release guide](docs/RELEASE.md) — build modes, configuration, signing, updates, and verification.
- [Automated releases](docs/AUTOMATED_RELEASES.md) — release workflow setup.
- [Project plan](docs/EXECPLAN.md) and [handoff](HANDOFF.md) — implementation status and remaining work.
- [GitHub workflows](docs/github-workflows.md) — CI and optional review automation.
- [Prompt caching](docs/PROMPT-CACHING.md) — provider-specific behavior and usage reporting.
- [Brand assets](brand/README.md) — icon sources and export instructions.

For bugs or feature requests, [open an issue](https://github.com/miles-chu10/dayboard/issues).
Include the DayBoard version, macOS version, and steps to reproduce; leave out credentials and
personal task, calendar, or email content.
