# Screenshot gallery

Captured January 1, 2027 (Pacific) on a GitHub-hosted Mac from `872a5de`, whose app code is the same as
the published DayBoard 1.3.29, using the repository's fictional demo fixtures. Captured with Node 24.

Each theme includes Home, the docked Assistant, Agenda, Calendar week/month, Tasks, Reminders,
Inbox, the full Assistant, Settings and the menu bar panel. Main windows are 1280×820 logical
pixels, drawn at 2× as 2560×1640. Settings (1640×1416) and the menu bar panel (720×1240) use their
own window sizes. The script sets these sizes itself, so a Mac with a smaller or non-Retina display
gives the same pictures.

Regenerate with the **Screenshots** workflow (`.github/workflows/screenshots.yml`), which runs
`npm run screenshots` on a throwaway Mac and keeps the PNGs as an artifact for 7 days. It sets that
Mac's clock to Tuesday, January 5, 2027, 2:15 PM, because the demo's events are dated from today and a
weekday afternoon fills the week view. Running `npm run screenshots` on your own Mac works too and uses
the real date. The script builds with `DAYBOARD_TEST=1`, creates a disposable demo profile for each
theme, checks that profile isolation is active, waits for fictional data and the expected theme, then
closes the demo apps. It does not connect personal sources or make live AI requests. Look at every
picture, then copy the PNGs here and to `website/assets/screens/` for the site.

The PNGs are direct screenshots, without compositing or altered interface content. They show
demo responses and do not establish live provider or account acceptance.
