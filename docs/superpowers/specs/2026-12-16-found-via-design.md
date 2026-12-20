# Asking how people found DayBoard

Date: 2026-12-16. Asked for by Miles; he picked option A below.

## Why

Two people have paid. One wrote in to say he came from a YouTube video about a different product called "DayBoard" and then searched. The other picked "Google or another search" at checkout, which says nothing about what he searched for. Miles wants to know where and how each buyer, and users in general, found the app, without breaking the privacy page's promise of no accounts and no tracking.

## Goals

- Learn the specific source (which video, search term or post), not only the channel.
- Hear from people who use the app but have not bought it.
- Keep every question optional, asked once, and send nothing unless the person presses Send.

Not goals: attribution by tracking links or cookies, tying an answer to a person or a purchase, changing the frozen Glaze app.

It would be a failure if the question nagged, blocked the app, or sent anything the privacy page does not describe.

## Approaches considered

A. Checkout detail plus an in-app question (chosen). A second optional text field at Stripe checkout, and a one-time card on Home. Covers buyers and non-buyers. Costs a Worker deploy, a D1 migration, a privacy page change and an app release.

B. Checkout detail only. Smallest change, but only reaches the few people who buy, and only at the moment of paying.

C. Ask buyers by email. Best detail per answer, but manual, outward-facing each time, and silent about non-buyers.

## Design

Checkout: the existing `foundvia` dropdown stays. A new optional text field `foundviadetail` ("Which one? (video, search term or post)", 200 characters) sits under it. Both stay on the Stripe Checkout Session. `billing/scripts/kpis.mjs` lists the typed details of paid sales.

App: `FoundViaCard` on Home, under the trial reminder. It shows from the day after the first run of a version that has it, so a new user is not asked in the first minutes and an existing user is asked the day after updating. It offers the same six choices as checkout and an optional 200-character line. "Send" posts the answer and hides the card for good. "Not now" hides it for good without sending. A failed send keeps the card and shows a toast. The state is one small file, `found-via.json`, in the app's data folder.

Service: `POST /v1/feedback/found-via` on the license Worker takes exactly `{ choice, detail?, appVersion, licenseState }`, stores one row in `found_via_answers` with the Worker's UTC day, and deletes rows older than 400 days. Five answers a minute per address.

Privacy decisions (Claude's calls, Miles can change them):

- The answer carries no install ID, license key or email, so it cannot be joined to a check-in or a purchase. The cost is that one person could answer twice (after wiping the app) and that buyers' in-app answers can't be matched to their order. The checkout fields cover buyers.
- Release builds only, never demo, preview, test, QA or App Store builds, the same gate as the daily check-in.
- The privacy page gets a `#found-via` entry, and the card links to it ("What's sent").

## Rollout

Each step needs Miles's OK: merge; back up D1 and apply migration `0011`; deploy the billing Worker (the checkout field goes live here); deploy the site (privacy page); release an app version. The Worker and the privacy page go live before the app release.

## Not verified here

Linux cloud session: no macOS build, packaged app or Electron E2E run, so the card was not seen in the real app.
