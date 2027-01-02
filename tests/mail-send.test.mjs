import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const { createOutbox } = await loadTs("main/services/mail-outbox.ts");
const { buildMessage, parseRecipients, recipientAddress, replySubject } = await loadTs(
  "main/services/mail-compose.ts",
);

function fakeTimers() {
  let now = 1_000;
  let next = 1;
  const pending = new Map();
  return {
    timers: {
      setTimeout: (callback, ms) => {
        const handle = next++;
        pending.set(handle, { at: now + ms, callback });
        return handle;
      },
      clearTimeout: (handle) => pending.delete(handle),
      now: () => now,
    },
    advance(ms) {
      now += ms;
      for (const [handle, timer] of [...pending]) {
        if (timer.at <= now) {
          pending.delete(handle);
          timer.callback();
        }
      }
    },
    pending: () => pending.size,
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("a held email sends when its undo window ends", async () => {
  const clock = fakeTimers();
  const sent = [];
  const results = [];
  const outbox = createOutbox({
    send: async (payload) => void sent.push(payload),
    onResult: (id, result) => results.push([id, result]),
    timers: clock.timers,
  });
  const ticket = outbox.queue("hello", 5000);
  assert.equal(ticket.sendAt, 6000);
  assert.equal(ticket.sent, undefined);
  clock.advance(4999);
  await settle();
  assert.deepEqual(sent, []);
  clock.advance(1);
  await settle();
  assert.deepEqual(sent, ["hello"]);
  assert.deepEqual(results, [[ticket.id, { ok: true }]]);
});

test("an email counts as unsent while it is held and until its send finishes", async () => {
  const clock = fakeTimers();
  let finish;
  const outbox = createOutbox({
    send: () => new Promise((resolve) => (finish = resolve)),
    onResult: () => {},
    timers: clock.timers,
  });
  outbox.queue("hello", 5000);
  assert.equal(outbox.unsent(), 1);
  const drained = outbox.drain();
  assert.equal(outbox.held(), 0);
  assert.equal(outbox.unsent(), 1);
  finish();
  await drained;
  assert.equal(outbox.unsent(), 0);
});

test("Undo stops a held email, and only once", async () => {
  const clock = fakeTimers();
  const sent = [];
  const outbox = createOutbox({
    send: async (payload) => void sent.push(payload),
    onResult: () => {},
    timers: clock.timers,
  });
  const ticket = outbox.queue("draft", 5000);
  assert.equal(outbox.cancel(ticket.id), true);
  assert.equal(outbox.cancel(ticket.id), false);
  clock.advance(10_000);
  await settle();
  assert.deepEqual(sent, []);
  assert.equal(clock.pending(), 0);
});

test("Undo after the email went reports it can't stop it", async () => {
  const clock = fakeTimers();
  const outbox = createOutbox({ send: async () => {}, onResult: () => {}, timers: clock.timers });
  const ticket = outbox.queue("late", 1000);
  clock.advance(1000);
  await settle();
  assert.equal(outbox.cancel(ticket.id), false);
});

test("quitting sends every held email instead of dropping it", async () => {
  const clock = fakeTimers();
  const sent = [];
  const outbox = createOutbox({
    send: async (payload) => {
      await settle();
      sent.push(payload);
    },
    onResult: () => {},
    timers: clock.timers,
  });
  outbox.queue("one", 5000);
  outbox.queue("two", 20_000);
  await outbox.drain();
  assert.deepEqual(sent.sort(), ["one", "two"]);
  assert.equal(outbox.held(), 0);
  assert.equal(clock.pending(), 0);
});

test("quitting reports a held email that failed to send", async () => {
  const clock = fakeTimers();
  const outbox = createOutbox({
    send: async (payload) => {
      if (payload === "bad") throw new Error("Gmail said no");
    },
    onResult: () => {},
    timers: clock.timers,
  });
  outbox.queue("good", 5000);
  outbox.queue("bad", 5000);
  await assert.rejects(outbox.drain(), (error) => {
    assert.equal(error.name, "MailNotSentError");
    assert.deepEqual(error.failures, ["Gmail said no"]);
    assert.match(error.message, /^An email couldn't be sent: Gmail said no$/);
    return true;
  });
  // Nothing is left to fail again once the user has been told.
  await outbox.drain();
});

test("an install hears about an email that failed while it waited for other work", async () => {
  const clock = fakeTimers();
  const outbox = createOutbox({
    send: async (payload) => {
      throw new Error(`${payload} failed`);
    },
    onResult: () => {},
    timers: clock.timers,
  });
  outbox.queue("earlier", 1000);
  clock.advance(1000);
  await settle();
  const start = outbox.failureCount();
  // Its Undo time ends, and the send fails, before the install gets to draining emails.
  outbox.queue("meanwhile", 5000);
  clock.advance(5000);
  await settle();
  outbox.queue("held", 5000);
  await assert.rejects(outbox.drain(start), (error) => {
    assert.deepEqual(error.failures, ["meanwhile failed", "held failed"]);
    return true;
  });
  // Without a starting point, only what this drain sends counts.
  await outbox.drain();
});

test("no undo window sends at once and returns the failure", async () => {
  const outbox = createOutbox({
    send: async () => {
      throw new Error("Gmail said no");
    },
    onResult: () => {},
  });
  const ticket = outbox.queue("now", 0);
  assert.deepEqual(await ticket.sent, { ok: false, error: "Gmail said no" });
});

const origin = {
  from: "Me <me@example.com>",
  date: new Date(Date.UTC(2026, 10, 18, 17, 0, 0)),
  messageId: "<id-1@dayboard>",
};

test("recipients accept plain and named addresses and reject the rest", () => {
  assert.deepEqual(parseRecipients("a@x.com, Sam Patel <sam@y.org>; b@z.co", "To"), [
    "a@x.com",
    '"Sam Patel" <sam@y.org>',
    "b@z.co",
  ]);
  assert.match(parseRecipients("Zoë <z@x.com>", "To")[0], /^=\?UTF-8\?B\?.+\?= <z@x\.com>$/);
  assert.throws(() => parseRecipients("not an address", "To"), /To: “not an address” isn't/);
  assert.throws(() => parseRecipients("a@x.com\r\nBcc: evil@x.com", "To"), /isn't an email/);
  assert.throws(
    () => parseRecipients(Array.from({ length: 51 }, (_, i) => `u${i}@x.com`).join(","), "Cc"),
    /at most 50/,
  );
});

test("a reply carries threading headers and can't inject headers through its subject", () => {
  const message = buildMessage(
    {
      to: ["Sam <sam@y.org>"],
      cc: ["a@x.com"],
      subject: "Lunch\r\nBcc: evil@x.com",
      body: "Sounds good.\nSee you.",
      inReplyTo: "<abc@mail>",
      references: "<root@mail> <abc@mail>",
    },
    origin,
  );
  const [head, body] = message.split("\r\n\r\n");
  assert.deepEqual(head.split("\r\n"), [
    "From: Me <me@example.com>",
    "Date: Wed, 18 Nov 2026 17:00:00 GMT",
    "Message-ID: <id-1@dayboard>",
    "To: Sam <sam@y.org>",
    "Cc: a@x.com",
    "Subject: Lunch Bcc: evil@x.com",
    "In-Reply-To: <abc@mail>",
    "References: <root@mail> <abc@mail>",
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
  ]);
  assert.equal(
    Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8"),
    "Sounds good.\r\nSee you.",
  );
  assert.ok(body.split("\r\n").every((line) => line.length <= 76));
  assert.equal(replySubject("Lunch"), "Re: Lunch");
  assert.equal(replySubject("RE: Lunch"), "RE: Lunch");
});

test("a new email needs a recipient and encodes a non-ASCII subject", () => {
  assert.throws(() => buildMessage({ to: [], subject: "x", body: "y" }, origin), /recipient/);
  const message = buildMessage({ to: ["a@x.com"], subject: "Café", body: "Hi" }, origin);
  assert.match(message, /\r\nTo: a@x\.com\r\nSubject: =\?UTF-8\?B\?Q2Fmw6k=\?=\r\n/);
});

test("the SMTP envelope uses the bare address of each recipient", () => {
  assert.equal(recipientAddress('"Sam Patel" <sam@y.org>'), "sam@y.org");
  assert.equal(recipientAddress("=?UTF-8?B?Wm/DqyA=?= <z@x.com>"), "z@x.com");
  assert.equal(recipientAddress("a@x.com"), "a@x.com");
});

// The handler, with Gmail, settings and the platform replaced.
const sent = [];
const broadcasts = [];
const handlers = new Map();
globalThis.__mailFixture = { demo: false, undoSeconds: 0 };
const stubs = {
  name: "mail-stubs",
  setup(build) {
    const map = {
      "../platform/index.js": `export const ipcMain = {
        handle: (channel, fn) => globalThis.__mailHandlers.set(channel, fn),
        broadcast: (channel, params) => globalThis.__mailBroadcasts.push([channel, params]),
      };
      export const logger = { info() {}, warn() {}, error() {} };
      export const app = { getPath: () => "/nonexistent" };`,
      "../services/file-store.js": `export const readJsonFile = async () =>
        globalThis.__mailFile ? JSON.parse(globalThis.__mailFile.toString("utf8")) : null;
      export const writeFileAtomic = async (_path, text) => {
        if (globalThis.__mailFixture.failWrite) throw new Error("disk full");
        globalThis.__mailFile = Buffer.from(text);
      };`,
      "./productivity.js": `export const requireAgendaScope = async () => globalThis.__mailFixture.scope ?? "google:test";
      export const getAccountsStatus = async () => ({ google: { email: "me@example.com" } });
      export const onAccountsChanged = () => () => {};`,
      "../services/demo-data.js": `export const assertNotDemo = (channel) => {
        if (globalThis.__mailFixture.demo) throw new Error(channel + ": changes are turned off in demo mode.");
      };
      export const isDemoMode = () => globalThis.__mailFixture.demoData !== false;
      export const demoSubscriptionMessages = () => [];`,
      "../services/mail-service.js": `export const otherMailScope = async () => globalThis.__mailFixture.otherScope ?? null;
      export const getReplyContext = async (id) => ({
        to: "Sam Patel <sam@y.org>", subject: "Lunch today?", messageId: "<m-" + id + "@mail>",
        references: "<m-" + id + "@mail>", threadId: "t-" + id,
      });
      export const sendMail = async (message) => {
        globalThis.__mailSent.push(message);
        return globalThis.__mailFixture.refused ?? [];
      };
      export const canFindLater = async () => !globalThis.__mailFixture.blind;
      export const modifyMessage = async (id, remove, add = []) => {
        if (globalThis.__mailFixture.failModify) throw new Error("Gmail is unreachable");
        globalThis.__mailModified.push([id, remove, add]);
      };
      export const threadHasReplyAfter = async () => false;
      export const listSubscriptionMessages = async () => globalThis.__mailSubscriptions ?? [];`,
      "../services/settings-store.js": `export const getSettings = async () => ({
        mail: { undoSendSeconds: globalThis.__mailFixture.undoSeconds },
      });`,
      "../services/pending-writes.js": "export const trackPendingWrite = (run) => run();",
      "node:dns/promises": `export const lookup = async () => [
        { address: "93.184.215.14", family: 4 },
      ];`,
      "node:https": `import { EventEmitter } from "node:events";
      export function request(url, options, callback) {
        const req = new EventEmitter();
        req.end = (body) => {
          globalThis.__mailPosts.push([String(url), options.method, body]);
          const response = new EventEmitter();
          response.statusCode = globalThis.__mailFixture.oneClickStatus ?? 200;
          response.resume = () => queueMicrotask(() => response.emit("end"));
          callback(response);
        };
        return req;
      }`,
    };
    build.onResolve({ filter: /.*/ }, (args) =>
      map[args.path] ? { path: args.path, namespace: "mail-stub" } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "mail-stub" }, (args) => ({
      contents: map[args.path],
      loader: "js",
    }));
  },
};
globalThis.__mailHandlers = handlers;
globalThis.__mailBroadcasts = broadcasts;
globalThis.__mailSent = sent;
const modified = [];
globalThis.__mailModified = modified;
const mail = await loadTs("main/handlers/mail.ts", [stubs]);
mail.registerMailHandlers();
const call = (channel, payload) => handlers.get(channel)({}, payload);
// Every send names the account it was written in, as the compose windows do.
const invoke = (channel, payload) =>
  call(
    channel,
    channel === "mail:send" && payload && !("expectedScope" in payload)
      ? { ...payload, expectedScope: "google:test" }
      : payload,
  );

test("mail:send validates before anything is queued", async () => {
  await assert.rejects(invoke("mail:send", null), /expected an object/);
  await assert.rejects(invoke("mail:send", { kind: "forward", body: "x" }), /"kind"/);
  await assert.rejects(invoke("mail:send", { kind: "new", to: "", body: "x" }), /recipient/);
  await assert.rejects(
    invoke("mail:send", { kind: "new", to: "a@x.com", body: "  " }),
    /Write a message/,
  );
  await assert.rejects(
    invoke("mail:send", { kind: "reply", id: "m1", body: "hi", cc: "nope" }),
    /Cc: “nope”/,
  );
  await assert.rejects(invoke("mail:send", { kind: "reply", body: "hi" }), /"id" is required/);
  assert.equal(sent.length, 0);
});

test("demo mode refuses to send", async () => {
  globalThis.__mailFixture.demo = true;
  try {
    await assert.rejects(
      invoke("mail:send", { kind: "new", to: "a@x.com", subject: "s", body: "b" }),
      /demo mode/,
    );
  } finally {
    globalThis.__mailFixture.demo = false;
  }
});

test("a reply sends in its thread to the original sender", async () => {
  const ticket = await invoke("mail:send", { kind: "reply", id: "m6", body: "See you at 12:30" });
  assert.equal(ticket.held, false);
  const message = sent.at(-1);
  assert.deepEqual(message.to, ['"Sam Patel" <sam@y.org>']);
  assert.equal(message.subject, "Re: Lunch today?");
  assert.equal(message.inReplyTo, "<m-m6@mail>");
  assert.equal(message.references, "<m-m6@mail>");
  assert.equal(message.body, "See you at 12:30");
  assert.ok(broadcasts.some(([channel]) => channel === "data:changed"));
});

test("with an undo window the email is held and Undo cancels it", async () => {
  globalThis.__mailFixture.undoSeconds = 5;
  try {
    const before = sent.length;
    const ticket = await invoke("mail:send", {
      kind: "new",
      to: "a@x.com",
      subject: "Hi",
      body: "Hello",
    });
    assert.equal(ticket.held, true);
    assert.ok(ticket.sendAt > Date.now() + 4000);
    assert.deepEqual(await invoke("mail:cancelSend", { id: ticket.id }), { cancelled: true });
    assert.deepEqual(await invoke("mail:cancelSend", { id: ticket.id }), { cancelled: false });
    await mail.drainMailOutbox();
    assert.equal(sent.length, before);
  } finally {
    globalThis.__mailFixture.undoSeconds = 0;
  }
});

test("a held email is not sent from a different account than the one that wrote it", async () => {
  globalThis.__mailFixture.undoSeconds = 5;
  try {
    const before = sent.length;
    const ticket = await invoke("mail:send", {
      kind: "new",
      to: "a@x.com",
      subject: "Hi",
      body: "Written while signed in to the first account",
    });
    assert.equal(ticket.held, true);
    // The Google account is switched inside the undo window.
    globalThis.__mailFixture.scope = "google:other";
    // Quitting hears about it too, instead of exiting as if the email had gone.
    await assert.rejects(mail.drainMailOutbox(), /account changed/i);
    assert.equal(sent.length, before);
    const result = broadcasts.findLast(
      ([channel, params]) => channel === "mail:sendResult" && params.id === ticket.id,
    );
    assert.equal(result[1].ok, false);
    assert.match(result[1].error, /account changed/i);
  } finally {
    delete globalThis.__mailFixture.scope;
    globalThis.__mailFixture.undoSeconds = 0;
  }
});

test("an email held for Gmail is not sent from another email account connected meanwhile", async () => {
  globalThis.__mailFixture.undoSeconds = 5;
  try {
    const before = sent.length;
    await invoke("mail:send", { kind: "new", to: "a@x.com", subject: "Hi", body: "From Gmail" });
    globalThis.__mailFixture.otherScope = "imap:0123456789ab";
    await assert.rejects(mail.drainMailOutbox(), /email account changed/);
    assert.equal(sent.length, before);
    // What is written in the other account goes out while it is connected.
    await call("mail:send", {
      kind: "new",
      to: "a@x.com",
      subject: "Hi",
      body: "From the other account",
      expectedScope: "imap:0123456789ab",
    });
    await mail.drainMailOutbox();
    assert.equal(sent.length, before + 1);
  } finally {
    delete globalThis.__mailFixture.otherScope;
    globalThis.__mailFixture.undoSeconds = 0;
  }
});

test("a recipient the server refused is named, and the email still counts as sent", async () => {
  const email = { kind: "new", to: "a@x.com, gone@x.com", subject: "Hi", body: "Hi" };
  globalThis.__mailFixture.refused = ["gone@x.com"];
  try {
    assert.deepEqual((await invoke("mail:send", email)).refused, ["gone@x.com"]);
    globalThis.__mailFixture.undoSeconds = 5;
    const ticket = await invoke("mail:send", email);
    assert.equal("refused" in ticket, false);
    await mail.drainMailOutbox();
    const result = broadcasts.findLast(
      ([channel, params]) => channel === "mail:sendResult" && params.id === ticket.id,
    );
    assert.deepEqual(result[1], { id: ticket.id, ok: true, refused: ["gone@x.com"] });
  } finally {
    delete globalThis.__mailFixture.refused;
    globalThis.__mailFixture.undoSeconds = 0;
  }
});

test("a draft is refused when the account changed while it was being written", async () => {
  const before = sent.length;
  await assert.rejects(
    call("mail:send", { kind: "new", to: "a@x.com", subject: "s", body: "b" }),
    /"expectedScope" is required/,
  );
  await assert.rejects(
    call("mail:send", {
      kind: "new",
      to: "a@x.com",
      subject: "s",
      body: "Written in the first account",
      expectedScope: "google:first",
    }),
    /account changed while you were writing/,
  );
  assert.equal(sent.length, before);
});

const lunch = {
  messageId: "m6",
  threadId: "t6",
  subject: "Lunch today?",
  from: "Sam Patel",
  fromEmail: "sam@y.org",
};

test("snoozing archives the email and records when it comes back", async () => {
  await assert.rejects(invoke("mail:snooze", { ...lunch, until: Date.now() }), /future/);
  await assert.rejects(
    invoke("mail:snooze", { ...lunch, until: Date.now() + 400 * 86_400_000 }),
    /at most a year/,
  );
  await assert.rejects(
    invoke("mail:snooze", { ...lunch, messageId: "", until: Date.now() + 3_600_000 }),
    /"messageId"/,
  );
  const until = Date.now() + 3_600_000;
  const entry = await invoke("mail:snooze", { ...lunch, until });
  assert.deepEqual(modified.at(-1), ["m6", ["INBOX"], []]);
  assert.equal(entry.kind, "snooze");
  assert.equal(entry.dueAt, until);
  const listed = await invoke("mail:schedule");
  assert.deepEqual(
    listed.map((item) => [item.kind, item.messageId]),
    [["snooze", "m6"]],
  );
  assert.ok(broadcasts.some(([channel]) => channel === "mail:scheduleChanged"));

  await invoke("mail:unsnooze", { messageId: "m6" });
  assert.deepEqual(modified.at(-1), ["m6", [], ["INBOX"]]);
  assert.deepEqual(await invoke("mail:schedule"), []);
});

test("an email that couldn't be found again later can't be snoozed or followed up", async () => {
  const before = modified.length;
  Object.assign(globalThis.__mailFixture, { blind: true, demoData: false });
  try {
    await assert.rejects(
      invoke("mail:snooze", { ...lunch, until: Date.now() + 3_600_000 }),
      /can't find this email again/,
    );
    await assert.rejects(invoke("mail:followUp", { ...lunch, days: 3 }), /can't look for replies/);
  } finally {
    delete globalThis.__mailFixture.blind;
    delete globalThis.__mailFixture.demoData;
  }
  assert.equal(modified.length, before);
  assert.deepEqual(await invoke("mail:schedule"), []);
});

test("a snooze that can't be saved leaves the email in the inbox", async () => {
  const before = modified.length;
  globalThis.__mailFixture.failWrite = true;
  try {
    await assert.rejects(
      invoke("mail:snooze", { ...lunch, until: Date.now() + 3_600_000 }),
      /disk full/,
    );
  } finally {
    globalThis.__mailFixture.failWrite = false;
  }
  // Never archived, and not listed as snoozed either.
  assert.equal(modified.length, before);
  assert.deepEqual(await invoke("mail:schedule"), []);
});

test("a snooze Gmail refuses is not left in the schedule", async () => {
  globalThis.__mailFixture.failModify = true;
  try {
    await assert.rejects(
      invoke("mail:snooze", { ...lunch, until: Date.now() + 3_600_000 }),
      /Gmail is unreachable/,
    );
    assert.deepEqual(await invoke("mail:schedule"), []);
    // Changing an existing snooze keeps the earlier time when Gmail fails.
    globalThis.__mailFixture.failModify = false;
    const first = await invoke("mail:snooze", { ...lunch, until: Date.now() + 3_600_000 });
    globalThis.__mailFixture.failModify = true;
    await assert.rejects(
      invoke("mail:snooze", { ...lunch, until: Date.now() + 7_200_000 }),
      /Gmail is unreachable/,
    );
    assert.deepEqual(
      (await invoke("mail:schedule")).map((item) => item.dueAt),
      [first.dueAt],
    );
  } finally {
    globalThis.__mailFixture.failModify = false;
    await invoke("mail:unsnooze", { messageId: "m6" });
  }
});

test("follow-ups take 1 to 30 days and can be cancelled", async () => {
  await assert.rejects(invoke("mail:followUp", { ...lunch, days: 0 }), /1 to 30/);
  await assert.rejects(invoke("mail:followUp", { ...lunch, days: 2.5 }), /1 to 30/);
  const entry = await invoke("mail:followUp", { ...lunch, days: 3 });
  assert.equal(entry.kind, "follow-up");
  assert.ok(Math.abs(entry.dueAt - entry.createdAt - 3 * 86_400_000) < 1000);
  assert.deepEqual(await invoke("mail:cancelFollowUp", { messageId: "m6" }), { removed: true });
  assert.deepEqual(await invoke("mail:cancelFollowUp", { messageId: "m6" }), { removed: false });
});

test("demo mode refuses to snooze, since that changes Gmail", async () => {
  globalThis.__mailFixture.demo = true;
  try {
    await assert.rejects(
      invoke("mail:snooze", { ...lunch, until: Date.now() + 3_600_000 }),
      /demo mode/,
    );
  } finally {
    globalThis.__mailFixture.demo = false;
  }
});

// One timestamp for every sample: the list puts the most recent sender first, so a clock tick
// between separate Date.now() calls would reorder senders with the same message count.
const newsletterDate = Date.now();
const newsletter = (fromEmail, overrides = {}) => ({
  from: fromEmail.split("@")[0],
  fromEmail,
  listUnsubscribe: "",
  listUnsubscribePost: "",
  unread: false,
  date: newsletterDate,
  ...overrides,
});

test("subscriptions unsubscribe by one-click POST, then by email, then in the browser", async () => {
  globalThis.__mailFixture.demoData = false;
  const posts = [];
  globalThis.__mailPosts = posts;
  globalThis.__mailFixture.oneClickStatus = 200;
  try {
    globalThis.__mailSubscriptions = [
      newsletter("news@one.example", {
        listUnsubscribe: "<https://one.example/u?id=1>, <mailto:u@one.example>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      }),
      newsletter("list@two.example", {
        listUnsubscribe: "<mailto:leave@two.example?subject=stop>",
      }),
      newsletter("deals@three.example", { listUnsubscribe: "<https://three.example/prefs>" }),
      newsletter("friend@example.com"),
    ];
    const { subscriptions } = await invoke("mail:subscriptions", { refresh: true });
    assert.deepEqual(
      subscriptions.map((item) => item.email),
      ["news@one.example", "list@two.example", "deals@three.example"],
    );

    assert.deepEqual(await invoke("mail:unsubscribe", { email: "news@one.example" }), {
      method: "one-click",
    });
    assert.deepEqual(posts, [["https://one.example/u?id=1", "POST", "List-Unsubscribe=One-Click"]]);

    const before = sent.length;
    assert.deepEqual(await invoke("mail:unsubscribe", { email: "list@two.example" }), {
      method: "email",
    });
    const unsubscribe = sent.slice(before)[0];
    assert.deepEqual(unsubscribe.to, ["leave@two.example"]);
    assert.equal(unsubscribe.subject, "unsubscribe");
    assert.equal(unsubscribe.body, "unsubscribe");

    assert.deepEqual(await invoke("mail:unsubscribe", { email: "deals@three.example" }), {
      method: "browser",
      url: "https://three.example/prefs",
    });
    // Unsubscribed senders leave the list; a page to finish in the browser keeps its row.
    const after = await invoke("mail:subscriptions");
    assert.deepEqual(
      after.subscriptions.map((item) => item.email),
      ["deals@three.example"],
    );
    await assert.rejects(invoke("mail:unsubscribe", { email: "nobody@x.com" }), /Refresh/);
  } finally {
    globalThis.__mailFixture.demoData = undefined;
  }
});

test("unsafe unsubscribe mailtos are not sent and fall back to a browser page", async () => {
  globalThis.__mailFixture.demoData = false;
  try {
    const before = sent.length;
    globalThis.__mailSubscriptions = [
      newsletter("news@list.example", {
        listUnsubscribe: "<mailto:someone@other.example?subject=x&body=y>",
      }),
      newsletter("prefs@list.example", {
        listUnsubscribe: "<mailto:someone@other.example>, <https://list.example/prefs>",
      }),
    ];
    await invoke("mail:subscriptions", { refresh: true });
    await assert.rejects(invoke("mail:unsubscribe", { email: "news@list.example" }), /own domain/);
    assert.equal(sent.length, before);
    assert.deepEqual(await invoke("mail:unsubscribe", { email: "prefs@list.example" }), {
      method: "browser",
      url: "https://list.example/prefs",
    });
    assert.equal(sent.length, before);
  } finally {
    globalThis.__mailFixture.demoData = undefined;
  }
});

test("a one-click link to this Mac's network falls back to the unsubscribe email", async () => {
  globalThis.__mailFixture.demoData = false;
  const posts = [];
  globalThis.__mailPosts = posts;
  try {
    globalThis.__mailSubscriptions = [
      newsletter("sneaky@example.com", {
        listUnsubscribe: "<https://192.168.1.1/unsub>, <mailto:leave@example.com>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      }),
    ];
    await invoke("mail:subscriptions", { refresh: true });
    assert.deepEqual(await invoke("mail:unsubscribe", { email: "sneaky@example.com" }), {
      method: "email",
    });
    assert.deepEqual(posts, []);
  } finally {
    globalThis.__mailFixture.demoData = undefined;
  }
});

test("an unsubscribe email isn't sent from an account connected during the one-click try", async () => {
  Object.assign(globalThis.__mailFixture, { demoData: false, oneClickStatus: 500 });
  // The web request is what takes time, so the account changes while it is out.
  globalThis.__mailPosts = {
    push: () => (globalThis.__mailFixture.otherScope = "imap:0123456789ab"),
  };
  try {
    globalThis.__mailSubscriptions = [
      newsletter("slow@example.com", {
        listUnsubscribe: "<https://public.example/unsub>, <mailto:leave@example.com>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      }),
    ];
    await invoke("mail:subscriptions", { refresh: true });
    const before = sent.length;
    await assert.rejects(
      invoke("mail:unsubscribe", { email: "slow@example.com" }),
      /email account changed/,
    );
    assert.equal(sent.length, before);
  } finally {
    delete globalThis.__mailFixture.otherScope;
    Object.assign(globalThis.__mailFixture, { demoData: undefined, oneClickStatus: 200 });
  }
});

test("a one-click 302 response falls back without another request", async () => {
  globalThis.__mailFixture.demoData = false;
  const posts = [];
  globalThis.__mailPosts = posts;
  globalThis.__mailFixture.oneClickStatus = 302;
  try {
    globalThis.__mailSubscriptions = [
      newsletter("bounce@example.com", {
        listUnsubscribe: "<https://public.example/unsub>, <mailto:leave@example.com>",
        listUnsubscribePost: "List-Unsubscribe=One-Click",
      }),
    ];
    await invoke("mail:subscriptions", { refresh: true });
    assert.deepEqual(await invoke("mail:unsubscribe", { email: "bounce@example.com" }), {
      method: "email",
    });
    assert.deepEqual(posts, [
      ["https://public.example/unsub", "POST", "List-Unsubscribe=One-Click"],
    ]);
  } finally {
    globalThis.__mailFixture.demoData = undefined;
    globalThis.__mailFixture.oneClickStatus = 200;
  }
});

test("demo mode lists sample subscriptions but never unsubscribes", async () => {
  globalThis.__mailFixture.demo = true;
  try {
    await assert.rejects(invoke("mail:unsubscribe", { email: "news@one.example" }), /demo mode/);
  } finally {
    globalThis.__mailFixture.demo = false;
  }
});
