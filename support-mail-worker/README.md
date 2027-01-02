# Support mail Worker

Mail for `support@getdayboard.com` (Send Feedback in the app, and the address on the site) goes
through this Worker instead of a plain Email Routing forward. For each message it:

1. Forwards it to the inbox in `FORWARD_TO`, exactly like the old "Send to an email" rule. This
   always happens first and never depends on step 2.
2. If a person wrote it (not a bounce, auto-reply or mailing list), starts the "DayBoard feedback
   check" scheduled task at most once per five minutes. Mail arriving inside that window gets one
   catch-up run when it ends. The request carries nothing from the email: the task finds new support
   mail in Gmail itself, labels it `Projects/DayBoard/Feedback` and writes a reply draft. It never
   sends mail.

If the task API refuses a start, the Worker logs `Feedback task did not start: HTTP <status>` with
the API's error type and message, and the email is still delivered. It also emails the inbox an
alert, described below. Every run of the task looks at
all unlabelled support mail from the last 30 days, so a later run picks up anything missed.

## Cooldown

The `FeedbackCooldown` Durable Object (`FEEDBACK_COOLDOWN`) keeps the five-minute limit global.
`wrangler deploy` creates it through the `migrations` entry; it uses SQLite-backed storage on the
Workers Free plan, with nothing to set up by hand. Mail arriving during a cooldown schedules one
catch-up run at the end of the window, so it doesn't wait for another email. Skips log
`Feedback task started recently; it runs again when the cooldown ends`. If the binding is missing or
the object is unavailable, mail is still forwarded and the task is not started; the next email after
the window can start it, and that run picks up everything unlabelled.

## Alert when the task doesn't start

Any failed start (a refused token, another API error or a timeout) sends one short email from
`alerts@getdayboard.com` to `FORWARD_TO`, whether it came from a new message or the catch-up run. It
gives the HTTP status, the API's error and how to replace the token. It never includes the sender,
subject or text of the customer's email.

- At most one alert goes out every 24 hours. An alert that couldn't be sent doesn't count, so the
  next failed start tries again.
- It uses the `ALERT_EMAIL` binding. Cloudflare sends to verified Email Routing addresses for free,
  and `alerts@` needs no mailbox or routing rule.
- No alert goes out when the task secrets are missing, when the cooldown object is unavailable, or
  when the task starts and then fails. After changing a token, check the logs rather than waiting
  for an alert, because an earlier alert that day silences the next one.

## Secrets

Set with `npx --prefix ../billing wrangler secret put <NAME>` from this folder, or in the dashboard
under Workers & Pages → dayboard-support-mail → Settings → Variables and Secrets (type Secret).
None of them belong in `wrangler.jsonc` or the repository.

- `FORWARD_TO`: the inbox address. It must be a verified destination address in Email Routing.
  Without it the Worker rejects mail so the sender gets a bounce instead of silence.
- `FEEDBACK_TASK_ID`: the scheduled task's id (`trig_…`).
- `FEEDBACK_TASK_TOKEN`: the task's API token. Make it at claude.ai/code/routines → the task → Edit
  → Trigger → API → Generate token. It is shown once. Paste it straight into Cloudflare; don't send
  it anywhere else. Regenerate it there to rotate, then update the secret.

Without the two task secrets the Worker forwards only.

## Deploy and switch over

Deploying and changing the routing rule each need Miles's OK.

```sh
# support-mail-worker/
npx --prefix ../billing wrangler deploy --dry-run   # uploads nothing
npx --prefix ../billing wrangler deploy
```

Then in the dashboard: Email → Email Routing → Routing rules → `support@getdayboard.com` → Edit →
Action "Send to a Worker" → `dayboard-support-mail` → Save. Send a test email to the address and
check that it arrives in the inbox and that the Worker's logs show `Feedback task started`.
Send two emails quickly; the logs should show one `Feedback task started` and one
`Feedback task started recently; it runs again when the cooldown ends`. About five minutes later,
the alarm should log another `Feedback task started`.

Rollback: set the rule's action back to "Send to an email" with the inbox address. Mail flows as
before, and the Worker can stay deployed unused.
