# DayBoard 1.3.18 — Sign in to AI subscriptions from Settings

DayBoard 1.3.18 lets you sign in to ChatGPT, Claude, Grok and Gemini subscriptions from
Settings → AI in your browser, and finds notes from more Granola servers.

## New

- **Sign in to subscription AI in your browser.** In **Settings → AI**, each subscription
  provider has a **Sign in** button next to it (**Sign in with ChatGPT** for ChatGPT). DayBoard
  starts the provider's own command-line login, which opens your browser; while it waits, the row
  says **Finish in your browser…** with **Open page** and **Cancel**. For Gemini, DayBoard opens
  Terminal running Antigravity, which signs in with Google the first time. DayBoard never reads or
  stores your account's tokens. The first-run AI step has the same button (#195).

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

## Updating

- Your data, sign-ins, trial and license stay where they are.

Apple Silicon, macOS 14+. AI and MCP remain optional.

Questions: support@getdayboard.com.
