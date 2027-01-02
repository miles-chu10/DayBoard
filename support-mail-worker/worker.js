/* global fetch, AbortSignal, console, Response, URL */
// Email Routing hands every message for support@getdayboard.com to this Worker. Delivery comes
// first and never depends on the rest: the message is forwarded to the inbox exactly as the old
// "Send to an email" rule did. Then, for mail a person wrote, the feedback scheduled task starts
// at most once per five minutes; each run scans all unlabelled support mail. A cooldown failure
// skips the start and never throws after the forward.
// Mail inside the window gets one catch-up run when it ends. If a start fails, the inbox gets a
// short alert, at most one a day, because nobody reads the Worker's logs.

const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines";
const FIRE_TIMEOUT_MS = 10_000;
const COOLDOWN_MS = 5 * 60_000;
const ALERT_INTERVAL_MS = 24 * 60 * 60_000;
const ALERT_FROM = { email: "alerts@getdayboard.com", name: "DayBoard support mail" };

export class FeedbackCooldown {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  async fetch(request) {
    if (new URL(request.url).pathname === "/start-failed") {
      await this.alertStartFailed(await request.text());
      return new Response(null, { status: 204 });
    }
    const now = Date.now();
    const last = (await this.storage.get("lastStart")) ?? 0;
    if (now - last < COOLDOWN_MS) {
      if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(last + COOLDOWN_MS);
      return new Response(null, { status: 429 });
    }
    await this.storage.put("lastStart", now);
    return new Response(null, { status: 204 });
  }

  async alarm() {
    await this.storage.put("lastStart", Date.now());
    await startFeedbackCheck(this.env, fetch, (reason) => this.alertStartFailed(reason));
  }

  /** Emails the inbox at most once a day. Only a sent alert counts, so a failed one is retried. */
  async alertStartFailed(reason) {
    if (!this.env.ALERT_EMAIL) {
      console.warn("Alert email not bound; the failed start is only in the logs");
      return;
    }
    // Another failure can arrive while the send is in flight, before lastAlert is saved.
    if (this.alerting) return;
    this.alerting = true;
    try {
      const now = Date.now();
      const last = await this.storage.get("lastAlert");
      if (last !== undefined && now - last < ALERT_INTERVAL_MS) return;
      await this.env.ALERT_EMAIL.send({
        from: ALERT_FROM,
        to: this.env.FORWARD_TO,
        subject: "DayBoard feedback check didn't start",
        text: alertText(reason),
      });
      await this.storage.put("lastAlert", now);
      console.log("Alert email sent");
    } catch (error) {
      console.error(`Alert email not sent: ${error?.code ?? error?.name ?? "error"}`);
    } finally {
      this.alerting = false;
    }
  }
}

function alertText(reason) {
  return [
    "Someone emailed support@getdayboard.com, but the scheduled feedback check didn't start.",
    "Their email was still forwarded to this inbox. Nobody has drafted a reply to it.",
    "",
    `Reason: ${reason}`,
    "",
    "HTTP 401 means the task's token was rejected. To fix it, open claude.ai/code/routines, edit",
    "the feedback check, and regenerate its API token. Then save the new token in Cloudflare as",
    "FEEDBACK_TASK_TOKEN on the dayboard-support-mail Worker.",
    "",
    "You get this alert at most once a day, so later emails may be affected too.",
  ].join("\n");
}

export default {
  async email(message, env) {
    if (!env.FORWARD_TO) {
      // Bounce rather than drop: the sender learns it didn't arrive, and nothing is lost silently.
      message.setReject("This address isn't accepting mail right now. Please try again later.");
      console.error("FORWARD_TO is not set; rejected the message");
      return;
    }
    await message.forward(env.FORWARD_TO);
    if (isAutomated(message)) return;
    if (!(await claimFeedbackStart(env))) return;
    await startFeedbackCheck(env);
  },
};

export async function claimFeedbackStart(env) {
  if (!env.FEEDBACK_COOLDOWN) {
    console.warn("Feedback cooldown not bound; forwarded only");
    return false;
  }
  try {
    const stub = env.FEEDBACK_COOLDOWN.get(env.FEEDBACK_COOLDOWN.idFromName("feedback-task"));
    const response = await stub.fetch("https://feedback-cooldown/claim", { method: "POST" });
    if (response.ok) return true;
    if (response.status === 429) {
      console.log("Feedback task started recently; it runs again when the cooldown ends");
      return false;
    }
    console.error(`Feedback cooldown returned status ${response.status}`);
    return false;
  } catch (error) {
    console.error(`Feedback cooldown unavailable: ${error?.name ?? "error"}`);
    return false;
  }
}

/** The cooldown object sends the alert, since it remembers when the last one went out. */
async function reportStartFailed(env, reason) {
  if (!env.FEEDBACK_COOLDOWN) return;
  try {
    const stub = env.FEEDBACK_COOLDOWN.get(env.FEEDBACK_COOLDOWN.idFromName("feedback-task"));
    await stub.fetch("https://feedback-cooldown/start-failed", { method: "POST", body: reason });
  } catch (error) {
    console.error(`Alert email not requested: ${error?.name ?? "error"}`);
  }
}

/** Bounces, auto-replies and mailing lists don't need a reply, so they don't start the task. */
export function isAutomated(message) {
  const header = (name) => (message.headers.get(name) ?? "").trim().toLowerCase();
  const sender = (message.from ?? "").toLowerCase();
  const autoSubmitted = header("auto-submitted");
  return (
    sender === "" ||
    /^(mailer-daemon|postmaster|no-?reply|do-?not-?reply)@/.test(sender) ||
    (autoSubmitted !== "" && autoSubmitted !== "no") ||
    ["bulk", "junk", "list", "auto_reply"].includes(header("precedence")) ||
    header("list-id") !== "" ||
    header("list-unsubscribe") !== "" ||
    header("x-autoreply") !== "" ||
    header("x-autorespond") !== ""
  );
}

// The request carries no text. This task opens a new project thread on each run, and those tasks
// can't be run with added text; the task finds new support mail in Gmail itself.
export async function startFeedbackCheck(
  env,
  fetchImpl = fetch,
  onFailed = (reason) => reportStartFailed(env, reason),
) {
  if (!env.FEEDBACK_TASK_ID || !env.FEEDBACK_TASK_TOKEN) {
    console.warn("Feedback task not configured; forwarded only");
    return "not-configured";
  }
  let reason;
  try {
    const response = await fetchImpl(
      `${FIRE_URL}/${encodeURIComponent(env.FEEDBACK_TASK_ID)}/fire`,
      {
        method: "POST",
        headers: {
          Authorization: `Bearer ${env.FEEDBACK_TASK_TOKEN}`,
          "anthropic-beta": "experimental-cc-routine-2026-04-01",
          "anthropic-version": "2023-06-01",
          "Content-Type": "application/json",
        },
        body: "{}",
        signal: AbortSignal.timeout(FIRE_TIMEOUT_MS),
      },
    );
    if (response.ok) {
      console.log("Feedback task started");
      return "started";
    }
    reason = `HTTP ${response.status}${await errorDetail(response, env)}`;
  } catch (error) {
    reason = error?.name ?? "error";
  }
  console.error(`Feedback task did not start: ${reason}`);
  await onFailed(reason);
  return "failed";
}

/** The API's error type and message, which name the cause, without the task's id or token. */
async function errorDetail(response, env) {
  try {
    const { error } = await response.json();
    const detail = [error?.type, error?.message]
      .filter(Boolean)
      .join(": ")
      .replaceAll(env.FEEDBACK_TASK_TOKEN, "[hidden]")
      .replaceAll(env.FEEDBACK_TASK_ID, "[hidden]");
    return detail ? ` (${detail.replace(/[\r\n]+/g, " ").slice(0, 200)})` : "";
  } catch {
    return "";
  }
}
