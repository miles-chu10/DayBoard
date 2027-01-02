# DayBoard architecture

DayBoard is a macOS desktop app. By default, tasks, calendar events, reminders, and mail stay in
their source systems. Optional list sync copies items between one Apple Reminders list and one
Google Tasks list. DayBoard stores its agenda state, settings, notes, and chat history in the local
profile. The web services for distribution, billing, and support deploy separately from the app.

## Desktop

The four React windows use the same sandboxed preload. Electron's main process owns provider
connections and local persistence. The optional assistant can call both DayBoard's loopback MCP
server and configured MCP servers, such as Granola; when **Use MCP tools in briefings and meeting
prep** is enabled, daily briefings and meeting prep can also call read-only tools on enabled custom
MCP servers, such as Google Drive.

![DayBoard desktop: React windows through the preload and IPC to main-process services, local storage, source providers, and optional AI and MCP integrations](architecture/dayboard-architecture.png)

[SVG](architecture/dayboard-architecture.svg) · [PlantUML source](architecture/dayboard-architecture.puml)

### Reminders and Google Tasks list sync

- **Settings → Sources → Sync Reminders and Google Tasks** stores the switch and selected list IDs
  in settings. The switch defaults to off and changing either list in Settings turns it off again.
  Sync requires a signed-in Google account and full Reminders access and is disabled in demo mode.
- `main/handlers/list-sync.ts` runs the sync in the main process. It shares one in-flight run with
  **Sync Now** and schedules background runs using the general refresh interval, with a five-minute
  minimum. It uses the existing Google Tasks APIs and the EventKit helper; no extra Google OAuth
  scope or DayBoard server is involved.
- `main/services/list-sync-plan.ts` plans pairs and writes. It adopts accepted Agenda links even
  for finished items returned by the provider reads, which look back 14 days for completions.
  It pairs open items only when the normalized title and due date match uniquely in both
  directions; ambiguous items are neither paired nor copied automatically. It skips recurring
  reminders and plans at most 20 copies per run, within the 200-open-item read cap per destination
  list. No new copies are made if either provider read is truncated. Since 1.3.21,
  reopens use available slots before copies. If the destination has no room, the planner defers
  the reopen and preserves both snapshots. For deferred pairs, the handler looks up missing
  items by their original IDs in the selected lists, outside the usual 14-day completed read
  window. It reports lookup failures in the sync status. If the reopen is still needed and the
  link still exists, the handler reopens the existing item when there's room and clears the
  deferral after success. A canceled reopen or removed link does not trigger a reopen write.
- For existing pairs the planner compares completion, title, and due-date snapshots per side.
  Conflicts are resolved per field in favor of Reminders. Title and date edits copy even when the
  item is finished, including an edit made in the same change as the completion. Sync copies notes only on creation,
  omits notes from updates, and never propagates deletes. When moving an existing reminder to a
  new date, the EventKit helper's `dueDate` patch preserves its time of day and time zone or
  floating time.
- `main/services/list-sync-store.ts` stores provider item keys, snapshots, and retired item keys
  per Google account in `userData/list-sync.json`. Deferred reopen state is stored on the pair
  alongside its snapshots and includes the reminder ref and list ID. Each run drops pairs whose Google
  Tasks list, or whose reminder's list, is no longer the chosen one, and removes the Agenda link
  sync made for them (a link the user made stays), so those items are copied to the new list. Pairs saved by 1.3.20 and 1.3.21 don't record who made the link, so a pair whose two sides differ in title or due date is treated as linked by the user. Pairs also use Agenda
  duplicate links, so they display once in Agenda, Home, and the menu bar. Unlinking ends the
  sync pair.

### Email accounts

`main/services/mail-service.ts` is the only way to read, change or send mail. It uses Gmail
(`gmail-imap.ts`, signed in with the Google account's app password) unless another email account is
saved, which then replaces Gmail until it is disconnected (`imap-mail.ts`, over IMAP and SMTP with a
password). The other account, its servers and its password are one file encrypted with `safeStorage`,
`userData/mail-account.bin`.

- IDs from the other account start with `imap:<account tag>:`, and its tag is its mail scope. An email
  held for Undo, a snooze or a follow-up only runs while the account it was made in is in use.
- Both servers must use TLS with a trusted certificate before the password is sent. Ports other than
  the implicit TLS ones must offer STARTTLS.
- `shared/mail-providers.ts` lists the known providers and turns away Microsoft addresses, which need
  OAuth, and Gmail addresses, which use the Google sign-in.
- Snoozing and following up first check that the server can find the email by its Message-ID. A server
  that doesn't search headers would leave a snoozed email in Archive and never find a reply.
- If the saved account can't be decrypted, mail stops with an error and Settings offers to disconnect
  it. Gmail doesn't take over, so an email can't start in one account and leave from the other.

## Web services and releases

The product website links to Stripe Checkout through the billing worker and to downloads on
GitHub Releases. The desktop app calls the billing worker for license activation and validation,
optional daily usage check-ins, and the optional one-time "How did you find DayBoard?" answer; the
updater fetches release metadata and packages from GitHub. Support mail has its own worker.

![DayBoard web services: website, billing, and support workers alongside Stripe, D1, Resend, and the GitHub release pipeline](architecture/dayboard-architecture-cloud.png)

[SVG](architecture/dayboard-architecture-cloud.svg) · [PlantUML source](architecture/dayboard-architecture-cloud.puml)

## Regenerate the diagrams

From the repository root, run PlantUML 1.2024.5 with Java, Graphviz, and network access for the
C4-PlantUML includes:

```sh
java -jar plantuml-1.2024.5.jar -failfast2 -tpng docs/architecture/*.puml
java -jar plantuml-1.2024.5.jar -failfast2 -tsvg docs/architecture/*.puml
```
