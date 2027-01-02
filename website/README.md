# DayBoard website

Static, dependency-free pages for DayBoard: a landing page, `download.html`, `pricing.html`, `beta.html` with the install steps (the page keeps its address from the beta), a guide, support and license pages. There is no build step; the `website/` folder is deployed as-is by the Worker in `website-worker/` to https://getdayboard.com.

## Preview

From the repository root:

```sh
python3 -m http.server 8765 --directory website --bind 127.0.0.1
```

Open `http://127.0.0.1:8765/`. Stop the server with Ctrl-C. Pages follow the visitor's light or dark setting, and the screenshots switch with it. This server ignores `_headers` and `404.html`; the deployed site applies them.

## Waitlist (closed)

The waitlist closed when DayBoard 1.3.0 shipped. `waitlist.html` and the signup forms are gone, and `_redirects` sends `/waitlist` and `/waitlist.html` to `/download` so old links keep working. Both signup routes are closed in source; deploying the billing Worker is a separate release gate, and stored addresses are preserved (see `billing/README.md`); `privacy.html` says how to have an address deleted.

## Site settings

`contactEmail` in `assets/site.js` fills every `a[data-contact]` link (the privacy, support and install pages).

## Pricing, refunds and download

`pricing.html` describes DayBoard Pro ($9 once; AI only; up to 3 Macs; 14-day AI trial), `refund.html` the 14-day refund policy, and `download.html` links the current release's DMG on GitHub. It currently links published `v1.3.30`, including its release notes and `SHA256SUMS.txt`. The DMG is 139,084,623 bytes (139.1 MB). When a new release ships, verify the published assets, then update the version, links and size in `download.html`, and the version named in the homepage badge and Road Map (`index.html`) and the guide's description (`docs.html`). Also update the homepage's three direct DMG links, its two version lines and DMG size (`index.html`), and `VERSION` and `DMG_SHA256` in `install.sh`; take the hash from the published `SHA256SUMS.txt`, after checking it against the DMG you downloaded. `tests/website-version.test.mjs` checks those references and pins the verified release version, DMG byte count and SHA-256. Update its `publishedDmg` values after checking the downloaded DMG; the offline test cannot verify a remote file itself. Screenshot captions name the version they were captured on; change them only after recapturing.

From beta 18 on, both the app and its DMG are Developer ID signed, notarized and stapled (the DMG passes `stapler validate` and `spctl` as Notarized Developer ID). Releases up to beta 17 notarized only the app. Google verified DayBoard's Google Calendar and Google Tasks access on December 1, 2026. From beta 19 on, licensing is on: everything that isn't AI stays free, and AI runs a 14-day trial on each Mac before it needs DayBoard Pro.

Buy buttons (`a[data-buy]`) carry the live checkout link in their HTML. `buyUrl` in `assets/site.js` is set to the live billing service's checkout page (`https://api.getdayboard.com/buy`), so the script keeps the buttons shown and hides any `[data-buy-pending]` note (only `thanks.html` has one). The home, download and pricing pages have no "checkout isn't open" note, because text-only readers such as AI agents read hidden HTML too. Set it to `""` to close checkout again. Only an HTTPS address is accepted. Each buy link names where it sits, as `data-buy="<tag>"` with the same tag in its HTML link (`/buy?from=<tag>`), and the script keeps that tag when it sets the address; checkout saves it with the sale so the KPI report can count sales per link. A buy link that sits beside a stated price also carries `data-buy-quoted`: the script then adds that price in cents (`&quoted=900`), and checkout opens Stripe directly while it charges exactly that (see `billing/README.md`, "Quoted price"). Every buy link states the price today, including **Get Pro, $9** in the header of every page; leave the attribute off any link that doesn't. Wrap a button's whole label in one `<span>` when it contains `data-price`, because a button's flex gap drops the spaces around nested spans. `tests/website-buy.test.mjs` pins the live address, checks checkout open and closed, and requires every link to carry a tag.

## Publishing

Codex and Claude use the same Wrangler command to publish `website/` through the `dayboard-website` Worker on `getdayboard.com`. Use a clean checkout of the reviewed site commit and the Wrangler version locked in `billing/package-lock.json`.

1. Run `node --test tests/website-*.test.mjs` from the repository root and preview the changed pages. Review `privacy.html` and check that the copy, install steps and download links match the verified app release. For a local bundle check, run Wrangler with `deploy --dry-run` against a disposable copy of the site config with a local Worker name and no production routes.
2. From `website-worker/`, use `npx --prefix ../billing wrangler whoami` to identify the existing Wrangler session and `npx --prefix ../billing wrangler deployments list` to confirm access to the intended Worker and record its active deployment. A deployment listing verifies read access. The approved deployment and its readback verify write access. Keep credentials out of logs and reports.
3. Get Miles's approval to deploy the exact site commit to `dayboard-website`, separate from the app release. From `website-worker/`, run:

   ```sh
   npx --prefix ../billing wrangler deploy
   ```

4. Read back the active deployment. Check the live home, download, privacy and changed pages, installer version and checksum, HTTPS and `www` redirects, security headers and 404 status using read-only requests. Record the site commit, deployment version and checks. The old signup procedure in [website-deploy.md](../docs/launch/website-deploy.md) is historical.

## Download buttons and the Terminal installer

The homepage's main action is **Download for Mac**, a direct link to the current release's DMG, in the hero, the Getting started section and the closing section. With scripts on, `assets/site.js` sends that click to `thanks.html#<version>`, which starts the same DMG download and shows the install steps. Its page views are the count of started downloads (`/thanks` in the KPI report's pages), because GitHub's download count also includes the Terminal installer, release checks and bots. `thanks.html` names no version, so a release changes nothing in it. Without scripts the buttons download the DMG directly. The header's **Download** button on every page goes to `download.html`.

On a phone, a tablet or a Windows PC, `assets/site.js` turns every `a[data-download]` button into **Send the link to my Mac**: it opens the share sheet where there is one (not on Windows) and otherwise copies `https://getdayboard.com/download`. The `[data-mac-only]` notes appear beside the buttons, and `thanks.html` starts no download there, so those visits no longer count as started downloads. An iPad that asks for the desktop site is told apart from a Mac by its touch points. Without scripts the buttons stay direct links.

`install.sh` is the script behind `curl -fsSL https://getdayboard.com/install.sh | bash`. It pins one release by `VERSION` and `DMG_SHA256`, downloads that DMG from the GitHub release over HTTPS, and refuses to install unless the SHA-256 matches, the DMG and the app are signed by Developer ID team `LGJS5APK9X`, and Gatekeeper (`spctl`) assesses both as `Notarized Developer ID`. It checks these itself because a file fetched with curl carries no quarantine flag, so macOS would not check it on first launch. It copies the app next to the destination, checks that copy, then swaps it in; it never uses sudo, stops if DayBoard is open, and `DAYBOARD_INSTALL_DIR` installs somewhere other than `/Applications`. It uses only Apple's tools from a fixed `PATH`, and nothing runs until the last line has arrived. `tests/website-install-script.test.mjs` runs it against stand-in tools for the install, replace and every refusal. Run it once on a real Mac after changing it (`DAYBOARD_INSTALL_DIR="$(mktemp -d)" bash website/install.sh` leaves the installed app alone). `_headers` serves it as plain text with `no-cache`.

## Header menus

Every page shares one header: a Product menu (three columns of feature links), a Resources menu (guide, install help, support, FAQ, GitHub), a plain Pricing link, a filled **Get Pro, $9** buy button and a quiet Download button. Below 1024px the header shows the `details.mobile-menu` list instead, grouped the same way, and keeps the buy button, shortened to **Pro $9**. `assets/navigation.js` opens a menu on click, on hover with a mouse, and closes it on Escape (focus returns to the button), an outside click or when focus leaves; without JavaScript the panels open on hover and focus. The markup is repeated in each page, so change all of them together; `tests/website-nav.test.mjs` checks they match.

## Cloudflare files

- `_headers` sets security headers, including a Content-Security-Policy whose `script-src` allows each page's inline head script by its sha256 hash. After editing a page's inline `<script>`, recompute the hashes from the repository root and update `_headers`:

  ```sh
  node -e 'const c=require("crypto"),fs=require("fs");for(const f of process.argv.slice(1)){const m=fs.readFileSync(f,"utf8").match(/<script>([\s\S]*?)<\/script>/);console.log(f,"sha256-"+c.createHash("sha256").update(m[1]).digest("base64"))}' website/*.html
  ```

- Visit counts come from Cloudflare Web Analytics with automatic setup: Cloudflare injects its beacon into HTML responses at the edge, so no page carries a snippet or site token. `_headers` allows the host `https://static.cloudflareinsights.com` in `script-src` (the injected beacon loads from a versioned path under it, with an integrity hash); the beacon reports to `/cdn-cgi/rum` on this site, which `connect-src 'self'` covers. `privacy.html` describes it. Any `Cache-Control: no-transform` on a page would stop the injection.
- `404.html` is what the site serves, with status 404, for unknown paths (`not_found_handling` in `website-worker/wrangler.jsonc`). It uses root-absolute URLs (`/assets/site.css`) because it's served at any depth.
- `_redirects` holds the site's redirects for retired pages (`/waitlist` to `/download`).
- `robots.txt` is the crawler policy and points to `sitemap.xml`. Each page has a `<link rel="canonical">` with its extensionless address (`/download`, not `/download.html`). When you add a page, add it to `sitemap.xml` and give it a canonical link.

## Assets

- `assets/screens/` contains copies of `docs/screenshots/`, captured by `npm run screenshots` from the isolated fictional demo. The 1.3.29 refresh shows a 1280×820 content window at 2× scale, producing 2560×1640 images. Copy matching light and dark images after recapturing, and keep the HTML image dimensions and social preview metadata in sync.
- The homepage hero is the interactive sample in `assets/demo.js`, `assets/demo-state.js` and `assets/demo.css`. It mirrors the app's demo mode (`main/services/demo-data.ts`) and current Home layout, uses the app's own color tokens for light and dark, and keeps every change in memory for that tab. Visitors without JavaScript see `light-home.png` and `dark-home.png` instead (a `<noscript>` figure). When the app's Home, sidebar or demo data changes, update the sample to match. The Assistant feature uses `light-ask.png` and `dark-ask.png` to show the docked panel beside Home. The calendar, task, reminder and mail gallery images come from the same capture. Visible captions and alt text identify fictional demo data and sample AI responses.
- Every page's social preview is `assets/og-image.png` (1200×630): Product Hunt gallery frame 1 (`01-board.png`, 1270×760, rebuilt with the 1.3.29 `dark-home.png`), cropped to 1270×667 with its color stripe kept and scaled down. Replace it when the app's look changes. The older Agenda previews and launch video are retained as historical assets but are no longer the homepage hero.
- `assets/icon-32.png` and `assets/icon-96.png` are the small-size logo, and `assets/icon-180.png` (Apple touch icon) is the full-bleed square logo. Sources and regeneration steps are in `brand/README.md`.
- `assets/fonts/` holds self-hosted Fraunces and Hanken Grotesk under the SIL Open Font License; their license texts sit beside them. No page loads third-party resources.

## Local checks

Run `node --test tests/website-signup.test.mjs tests/website-buy.test.mjs` for the existing signup and checkout gates. Preview the homepage, gallery tabs, theme switch, guide and download page at desktop and mobile widths. The guide's shortcuts follow `renderer/lib/shortcuts.ts`, `renderer/components/shell.tsx`, `renderer/components/tab-strip.tsx`, the mail handlers and `main/window.ts`; Quick Capture's default comes from `main/services/settings-store.ts`.

`scripts/verify-website.mjs` is a post-deploy check that writes a synthetic signup to the supplied API. Do not use it as a read-only local page check or point it at production without authorization.
