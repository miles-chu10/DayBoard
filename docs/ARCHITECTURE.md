# DayBoard architecture

DayBoard is a macOS desktop app. Tasks, calendar events, reminders, and mail stay in their source
systems; DayBoard stores its own agenda state, settings, notes, and chat history in the local
profile. The web services for distribution, billing, and support deploy separately from the app.

## Desktop

The four React windows use the same sandboxed preload. Electron's main process owns provider
connections and local persistence. The optional assistant can call both DayBoard's loopback MCP
server and configured MCP servers, such as Granola; when **Use MCP tools in briefings and meeting
prep** is enabled, daily briefings and meeting prep can also call read-only tools on enabled custom
MCP servers, such as Google Drive.

![DayBoard desktop: React windows through the preload and IPC to main-process services, local storage, source providers, and optional AI and MCP integrations](architecture/dayboard-architecture.png)

[SVG](architecture/dayboard-architecture.svg) · [PlantUML source](architecture/dayboard-architecture.puml)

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
