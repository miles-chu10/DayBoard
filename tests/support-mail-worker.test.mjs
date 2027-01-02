import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

import worker, {
  FeedbackCooldown,
  isAutomated,
  startFeedbackCheck,
} from "../support-mail-worker/worker.js";

const root = join(import.meta.dirname, "..");

// Like the Headers on an incoming message, but without the WHATWG checks, so a test can pass the
// raw values a hostile sender might put in a header.
function rawHeaders(values) {
  const map = new Map(Object.entries(values).map(([name, value]) => [name.toLowerCase(), value]));
  return { get: (name) => map.get(name.toLowerCase()) ?? null };
}

function fakeMessage(headers = {}, from = "user@example.com") {
  const calls = [];
  return {
    calls,
    from,
    to: "support@getdayboard.com",
    headers: rawHeaders({
      "Message-ID": "<abc@example.com>",
      Subject: "DayBoard feedback (1.3.10)",
      ...headers,
    }),
    async forward(to) {
      calls.push(["forward", to]);
    },
    setReject(reason) {
      calls.push(["reject", reason]);
    },
  };
}

function fakeCooldown(env, { getError, fetchImpl } = {}) {
  const values = new Map();
  let alarm = null;
  const instance = new FeedbackCooldown(
    {
      storage: {
        async get(key) {
          return values.get(key);
        },
        async put(key, value) {
          values.set(key, value);
        },
        async getAlarm() {
          return alarm;
        },
        async setAlarm(time) {
          alarm = time;
        },
        async deleteAlarm() {
          alarm = null;
        },
      },
    },
    env,
  );
  return {
    idFromName: () => "feedback-task",
    get() {
      if (getError) throw getError;
      return {
        fetch: (url, init) =>
          fetchImpl ? fetchImpl(url, init) : instance.fetch(new Request(url, init)),
      };
    },
    getAlarm: () => alarm,
    async runAlarm() {
      if (alarm === null) throw new Error("No alarm is scheduled");
      alarm = null;
      await instance.alarm();
    },
  };
}

function makeEnv(overrides = {}) {
  const env = {
    FORWARD_TO: "inbox@example.com",
    FEEDBACK_TASK_ID: "trig_test",
    FEEDBACK_TASK_TOKEN: "token-value",
    ...overrides,
  };
  if (!Object.hasOwn(overrides, "FEEDBACK_COOLDOWN")) {
    env.FEEDBACK_COOLDOWN = fakeCooldown(env);
  }
  return env;
}

async function withFetch(impl, run) {
  const original = globalThis.fetch;
  globalThis.fetch = impl;
  try {
    return await run();
  } finally {
    globalThis.fetch = original;
  }
}

test("forwards first, then starts the feedback task once with no text", async () => {
  const message = fakeMessage();
  const requests = [];
  const env = makeEnv();
  await withFetch(
    async (url, init) => {
      message.calls.push(["fire"]);
      requests.push({ url, init });
      return new Response('{"type":"routine_fire"}', { status: 200 });
    },
    () => worker.email(message, env),
  );

  assert.deepEqual(message.calls, [["forward", "inbox@example.com"], ["fire"]]);
  assert.equal(await env.FEEDBACK_COOLDOWN.getAlarm(), null);
  assert.equal(requests.length, 1);
  const [{ url, init }] = requests;
  assert.equal(url, "https://api.anthropic.com/v1/claude_code/routines/trig_test/fire");
  assert.equal(init.method, "POST");
  assert.equal(init.headers.Authorization, "Bearer token-value");
  assert.equal(init.headers["anthropic-beta"], "experimental-cc-routine-2026-04-01");
  assert.equal(init.headers["anthropic-version"], "2023-06-01");
  assert.deepEqual(JSON.parse(init.body), {}, "nothing from the email leaves the Worker");
});

test("a failed or hung start never throws after the forward", async () => {
  for (const impl of [
    async () => new Response("nope", { status: 401 }),
    async () => {
      throw new TypeError("network down");
    },
  ]) {
    const message = fakeMessage();
    await withFetch(impl, () => worker.email(message, makeEnv()));
    assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
  }
  assert.equal(
    await startFeedbackCheck(makeEnv(), async () => new Response("", { status: 429 })),
    "failed",
  );
});

test("a refused start logs the API's error type and message, and nothing else", async () => {
  const logged = [];
  const original = console.error;
  console.error = (line) => logged.push(line);
  try {
    const refusal = JSON.stringify({
      type: "error",
      error: { type: "permission_error", message: "No access\r\nto this endpoint" },
    });
    assert.equal(
      await startFeedbackCheck(makeEnv(), async () => new Response(refusal, { status: 403 })),
      "failed",
    );
    assert.equal(
      await startFeedbackCheck(makeEnv(), async () => new Response("<html>", { status: 502 })),
      "failed",
    );
  } finally {
    console.error = original;
  }
  assert.deepEqual(logged, [
    "Feedback task did not start: HTTP 403 (permission_error: No access to this endpoint)",
    "Feedback task did not start: HTTP 502",
  ]);
});

test("without the task secrets it still forwards and makes no request", async () => {
  const message = fakeMessage();
  let fired = false;
  const env = makeEnv({ FEEDBACK_TASK_ID: undefined, FEEDBACK_TASK_TOKEN: undefined });
  await withFetch(
    async () => {
      fired = true;
      return new Response("");
    },
    () => worker.email(message, env),
  );
  assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
  assert.equal(fired, false);
});

test("without a forwarding address it bounces instead of dropping the message", async () => {
  const message = fakeMessage();
  await withFetch(
    async () => assert.fail("must not start the task"),
    () => worker.email(message, makeEnv({ FORWARD_TO: "" })),
  );
  assert.equal(message.calls.length, 1);
  assert.equal(message.calls[0][0], "reject");
});

test("bounces, auto-replies and list mail are forwarded but don't start the task", async () => {
  const automated = [
    fakeMessage({}, "MAILER-DAEMON@mx.example.com"),
    fakeMessage({}, "noreply@example.com"),
    fakeMessage({ "Auto-Submitted": "auto-replied" }),
    fakeMessage({ Precedence: "bulk" }),
    fakeMessage({ "List-Unsubscribe": "<mailto:x@example.com>" }),
    fakeMessage({ "List-Id": "news.example.com" }),
    fakeMessage({ "X-Autoreply": "yes" }),
  ];
  for (const message of automated) {
    assert.equal(isAutomated(message), true, message.from);
    await withFetch(
      async () => assert.fail("must not start the task"),
      () => worker.email(message, makeEnv()),
    );
    assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
  }
  assert.equal(isAutomated(fakeMessage({ "Auto-Submitted": "no" })), false);
  assert.equal(isAutomated(fakeMessage()), false);
});

test("ten messages start one task until the five-minute cooldown expires", async (t) => {
  const now = 1_000_000;
  t.mock.timers.enable({ apis: ["Date"], now });
  try {
    const messages = Array.from({ length: 10 }, () => fakeMessage());
    const env = makeEnv();
    const requests = [];
    await withFetch(
      async (url, init) => {
        requests.push({ url, init });
        return new Response("", { status: 200 });
      },
      async () => {
        for (const message of messages) await worker.email(message, env);
      },
    );

    assert.equal(messages.filter((message) => message.calls[0][0] === "forward").length, 10);
    assert.equal(requests.length, 1);
    const alarmTime = now + 5 * 60_000;
    assert.equal(await env.FEEDBACK_COOLDOWN.getAlarm(), alarmTime);

    t.mock.timers.setTime(now + 4 * 60_000 + 59_000);
    const insideCooldown = fakeMessage();
    await withFetch(
      async (url, init) => {
        requests.push({ url, init });
        return new Response("", { status: 200 });
      },
      () => worker.email(insideCooldown, env),
    );
    assert.deepEqual(insideCooldown.calls, [["forward", "inbox@example.com"]]);
    assert.equal(requests.length, 1);
    assert.equal(await env.FEEDBACK_COOLDOWN.getAlarm(), alarmTime);

    t.mock.timers.setTime(alarmTime);
    await withFetch(
      async (url, init) => {
        requests.push({ url, init });
        return new Response("", { status: 200 });
      },
      () => env.FEEDBACK_COOLDOWN.runAlarm(),
    );
    assert.equal(requests.length, 2);
    assert.equal(
      requests[1].url,
      "https://api.anthropic.com/v1/claude_code/routines/trig_test/fire",
    );
    assert.equal(requests[1].init.method, "POST");
    assert.equal(requests[1].init.body, "{}");
    assert.equal(await env.FEEDBACK_COOLDOWN.getAlarm(), null);

    t.mock.timers.setTime(alarmTime + 1);
    const afterCatchUp = fakeMessage();
    await withFetch(
      async (url, init) => {
        requests.push({ url, init });
        return new Response("", { status: 200 });
      },
      () => worker.email(afterCatchUp, env),
    );
    assert.deepEqual(afterCatchUp.calls, [["forward", "inbox@example.com"]]);
    assert.equal(requests.length, 2);
    assert.equal(await env.FEEDBACK_COOLDOWN.getAlarm(), alarmTime + 5 * 60_000);
  } finally {
    t.mock.timers.reset();
  }
});

test("a missing cooldown binding still forwards and skips the task", async () => {
  const message = fakeMessage();
  let fetched = false;
  await withFetch(
    async () => {
      fetched = true;
      return new Response("", { status: 200 });
    },
    () => worker.email(message, makeEnv({ FEEDBACK_COOLDOWN: undefined })),
  );

  assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
  assert.equal(fetched, false);
});

test("cooldown failures still forward and skip the task", async () => {
  const failures = [
    { getError: new TypeError("namespace unavailable") },
    {
      fetchImpl: async () => {
        throw new TypeError("stub unavailable");
      },
    },
    { fetchImpl: async () => new Response("", { status: 500 }) },
  ];
  let fires = 0;

  for (const failure of failures) {
    const env = makeEnv();
    env.FEEDBACK_COOLDOWN = fakeCooldown(env, failure);
    const message = fakeMessage();
    await withFetch(
      async () => {
        fires++;
        return new Response("", { status: 200 });
      },
      () => worker.email(message, env),
    );
    assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
  }
  assert.equal(fires, 0);
});

test("automated messages do not consume the cooldown", async () => {
  const env = makeEnv();
  const automated = fakeMessage({}, "mailer-daemon@example.com");
  const human = fakeMessage();
  let fires = 0;
  await withFetch(
    async () => {
      fires++;
      human.calls.push(["fire"]);
      return new Response("", { status: 200 });
    },
    async () => {
      await worker.email(automated, env);
      await worker.email(human, env);
    },
  );

  assert.deepEqual(automated.calls, [["forward", "inbox@example.com"]]);
  assert.deepEqual(human.calls, [["forward", "inbox@example.com"], ["fire"]]);
  assert.equal(fires, 1);
});

const REFUSED = async () =>
  new Response(
    JSON.stringify({ error: { type: "authentication_error", message: "Invalid token" } }),
    { status: 401 },
  );

function fakeAlertEmail() {
  const sent = [];
  return {
    sent,
    async send(message) {
      sent.push(message);
      return { messageId: "<alert@getdayboard.com>" };
    },
  };
}

test("a refused start emails the inbox what failed, with nothing from the customer's mail", async () => {
  const ALERT_EMAIL = fakeAlertEmail();
  const message = fakeMessage({ Subject: "Private question" }, "customer@example.com");
  await withFetch(REFUSED, () => worker.email(message, makeEnv({ ALERT_EMAIL })));

  assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
  assert.equal(ALERT_EMAIL.sent.length, 1);
  const [alert] = ALERT_EMAIL.sent;
  assert.equal(alert.to, "inbox@example.com");
  assert.equal(alert.from.email, "alerts@getdayboard.com");
  assert.match(alert.subject, /feedback check/i);
  assert.match(alert.text, /HTTP 401 \(authentication_error: Invalid token\)/);
  assert.doesNotMatch(
    JSON.stringify(alert),
    /customer@example\.com|Private question|token-value|trig_test/,
  );
});

test("a start that works sends no alert", async () => {
  const ALERT_EMAIL = fakeAlertEmail();
  await withFetch(
    async () => new Response("", { status: 200 }),
    () => worker.email(fakeMessage(), makeEnv({ ALERT_EMAIL })),
  );
  assert.equal(ALERT_EMAIL.sent.length, 0);
});

test("repeated refusals send one alert a day", async (t) => {
  const now = 1_000_000;
  const day = 24 * 60 * 60_000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const ALERT_EMAIL = fakeAlertEmail();
  const env = makeEnv({ ALERT_EMAIL });
  await withFetch(REFUSED, async () => {
    await worker.email(fakeMessage(), env);
    t.mock.timers.setTime(now + day - 1);
    await worker.email(fakeMessage(), env);
    assert.equal(ALERT_EMAIL.sent.length, 1);
    t.mock.timers.setTime(now + day + 5 * 60_000);
    await worker.email(fakeMessage(), env);
    assert.equal(ALERT_EMAIL.sent.length, 2);
  });
});

test("a refused catch-up run sends the alert too", async () => {
  const ALERT_EMAIL = fakeAlertEmail();
  const env = makeEnv({ ALERT_EMAIL });
  await withFetch(
    async () => new Response("", { status: 200 }),
    async () => {
      await worker.email(fakeMessage(), env);
      await worker.email(fakeMessage(), env);
    },
  );
  await withFetch(REFUSED, () => env.FEEDBACK_COOLDOWN.runAlarm());
  assert.equal(ALERT_EMAIL.sent.length, 1);
  assert.match(ALERT_EMAIL.sent[0].text, /HTTP 401/);
});

test("an alert that can't be sent never throws and is tried again next time", async (t) => {
  const now = 1_000_000;
  t.mock.timers.enable({ apis: ["Date"], now });
  const ALERT_EMAIL = fakeAlertEmail();
  const send = ALERT_EMAIL.send;
  ALERT_EMAIL.send = async () => {
    throw Object.assign(new Error("no"), { code: "E_DELIVERY_FAILED" });
  };
  const env = makeEnv({ ALERT_EMAIL });
  const message = fakeMessage();
  await withFetch(REFUSED, async () => {
    await worker.email(message, env);
    assert.deepEqual(message.calls, [["forward", "inbox@example.com"]]);
    ALERT_EMAIL.send = send;
    t.mock.timers.setTime(now + 5 * 60_000);
    await worker.email(fakeMessage(), env);
  });
  assert.equal(ALERT_EMAIL.sent.length, 1);
});

test("a catch-up run survives an alert that can't be sent", async () => {
  const ALERT_EMAIL = {
    async send() {
      throw new Error("no");
    },
  };
  const env = makeEnv({ ALERT_EMAIL });
  await withFetch(REFUSED, async () => {
    await worker.email(fakeMessage(), env);
    await worker.email(fakeMessage(), env);
    await env.FEEDBACK_COOLDOWN.runAlarm();
  });
  assert.equal(env.FEEDBACK_COOLDOWN.getAlarm(), null);
});

test("two failures at the same moment send one alert", async () => {
  const ALERT_EMAIL = fakeAlertEmail();
  const env = makeEnv({ ALERT_EMAIL });
  const report = () =>
    env.FEEDBACK_COOLDOWN.get().fetch("https://feedback-cooldown/start-failed", {
      method: "POST",
      body: "HTTP 401",
    });
  await Promise.all([report(), report()]);
  assert.equal(ALERT_EMAIL.sent.length, 1);
});

test("an API error that repeats the task id or token is redacted", async () => {
  const ALERT_EMAIL = fakeAlertEmail();
  const error = { type: "not_found_error", message: "trig_test not found for token-value" };
  await withFetch(
    async () => new Response(JSON.stringify({ error }), { status: 404 }),
    () => worker.email(fakeMessage(), makeEnv({ ALERT_EMAIL })),
  );
  assert.match(ALERT_EMAIL.sent[0].text, /not_found_error: \[hidden\] not found for \[hidden\]/);
  assert.doesNotMatch(ALERT_EMAIL.sent[0].text, /trig_test|token-value/);
});

test("Worker config can email alerts only from the alerts address", () => {
  const text = readFileSync(join(root, "support-mail-worker", "wrangler.jsonc"), "utf8");
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));
  assert.deepEqual(config.send_email, [
    { name: "ALERT_EMAIL", allowed_sender_addresses: ["alerts@getdayboard.com"] },
  ]);
});

test("Worker config declares the feedback cooldown Durable Object", () => {
  const text = readFileSync(join(root, "support-mail-worker", "wrangler.jsonc"), "utf8");
  const config = JSON.parse(text.replace(/^\s*\/\/.*$/gm, "").replace(/,(\s*[}\]])/g, "$1"));
  assert.equal(config.name, "dayboard-support-mail");
  assert.equal(config.main, "worker.js");
  assert.equal(config.vars, undefined);
  assert.equal(config.workers_dev, false);
  assert.ok(
    config.durable_objects.bindings.some(
      ({ name, class_name }) => name === "FEEDBACK_COOLDOWN" && class_name === "FeedbackCooldown",
    ),
  );
  assert.ok(
    config.migrations.some(({ new_sqlite_classes }) =>
      new_sqlite_classes?.includes("FeedbackCooldown"),
    ),
  );
  assert.equal(typeof FeedbackCooldown, "function");
  assert.doesNotMatch(text, /@gmail\.com|trig_|sk-ant-/);
});
