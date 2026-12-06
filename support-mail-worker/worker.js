/* global fetch, AbortSignal, console, Response */
// Email Routing hands every message for support@getdayboard.com to this Worker. Delivery comes
// first and never depends on the rest: the message is forwarded to the inbox exactly as the old
// "Send to an email" rule did. Then, for mail a person wrote, the feedback scheduled task starts
// at most once per five minutes; each run scans all unlabelled support mail. A cooldown failure
// skips the start and never throws after the forward.
// Mail inside the window gets one catch-up run when it ends.

const FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines";
const FIRE_TIMEOUT_MS = 10_000;
const COOLDOWN_MS = 5 * 60_000;

export class FeedbackCooldown {
  constructor(state, env) {
    this.storage = state.storage;
    this.env = env;
  }

  async fetch() {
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
    await startFeedbackCheck(this.env);
  }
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
export async function startFeedbackCheck(env, fetchImpl = fetch) {
  if (!env.FEEDBACK_TASK_ID || !env.FEEDBACK_TASK_TOKEN) {
    console.warn("Feedback task not configured; forwarded only");
    return "not-configured";
  }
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
    if (!response.ok) {
      console.error(
        `Feedback task did not start: HTTP ${response.status}${await errorDetail(response)}`,
      );
      return "failed";
    }
    console.log("Feedback task started");
    return "started";
  } catch (error) {
    console.error(`Feedback task did not start: ${error?.name ?? "error"}`);
    return "failed";
  }
}

/** The API's error type and message, which name the cause without any token or mail content. */
async function errorDetail(response) {
  try {
    const { error } = await response.json();
    const detail = [error?.type, error?.message].filter(Boolean).join(": ");
    return detail ? ` (${detail.replace(/[\r\n]+/g, " ").slice(0, 200)})` : "";
  } catch {
    return "";
  }
}
