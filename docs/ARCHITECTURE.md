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
  in settings. The switch defaults to off. Sync requires a signed-in Google account and full
  Reminders access and is disabled in demo mode.
- `main/handlers/list-sync.ts` runs the sync in the main process. It shares one in-flight run with
  **Sync Now** and schedules background runs using the general refresh interval, with a five-minute
  minimum. It uses the existing Google Tasks APIs and the EventKit helper; no extra Google OAuth
  scope or DayBoard server is involved.
- `main/services/list-sync-plan.ts` plans pairs and writes. It adopts eligible open items already
  linked or matching by normalized title and due date, and creates at most 20 copies per run. It
  skips recurring reminders and suppresses new copies when either list could not be read in full.
  Provider reads include completed items from the past 14 days. For known pairs the planner
  compares completion, title, and due-date snapshots per side. Conflicts are resolved per field in
  favor of Reminders. It does not propagate deletes or later note edits.
- `main/services/list-sync-store.ts` stores provider item keys, snapshots, and retired item keys
  per Google account in `userData/list-sync.json`. Pairs also use Agenda duplicate links, so they
  display once in Agenda, Home, and the menu bar. Unlinking ends the sync pair.

## Web services and releases

The product website links to Stripe Checkout through the billing worker and to downloads on
GitHub Releases. The desktop license client calls the billing worker; the updater fetches
release metadata and packages from GitHub. Support mail has its own worker.

![DayBoard web services: website, billing, and support workers alongside Stripe, D1, Resend, and the GitHub release pipeline](architecture/dayboard-architecture-cloud.png)

[SVG](architecture/dayboard-architecture-cloud.svg) · [PlantUML source](architecture/dayboard-architecture-cloud.puml)

## Regenerate the diagrams

From the repository root, run PlantUML 1.2024.5 with Java, Graphviz, and network access for the
C4-PlantUML includes:

```sh
java -jar plantuml-1.2024.5.jar -failfast2 -tpng docs/architecture/*.puml
java -jar plantuml-1.2024.5.jar -failfast2 -tsvg docs/architecture/*.puml
```
