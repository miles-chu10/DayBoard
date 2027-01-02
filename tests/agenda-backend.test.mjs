import { fixtureImport } from "./fixture-imports.mjs";
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { URL } from "node:url";
import process from "node:process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { build } from "esbuild";

const root = new URL("..", import.meta.url).pathname;
let bundleSequence = 0;

function settings() {
  return {
    sources: {
      tasks: { enabled: true },
      reminders: { enabled: true },
      mail: { enabled: true },
      calendar: { enabled: true },
    },
    calendar: { visibility: {}, range: "next-7-days", newEvents: "" },
    lists: { tasks: {}, reminders: {} },
    mail: { maxMessages: 25 },
  };
}

function fixture(userData) {
  return {
    userData,
    handlers: new Map(),
    broadcasts: [],
    settings: settings(),
    email: "agenda@example.test",
    googleConnected: true,
    googleCalendarError: null,
    macAccess: "not-determined",
    macEvents: [],
    macCalls: { creates: [], finds: [] },
    failMacCreateOnce: null,
    tasks: new Set(["list-1:task-1"]),
    reminders: new Set(["reminder-1"]),
    calendarItems: [],
    remoteEvents: new Map(),
    calls: { calendarRanges: [], creates: 0, finds: 0 },
    failCreateOnce: false,
    failNextWrite: false,
  };
}

const backendStub = `
const fixture = () => globalThis.__agendaFixture;
export const app = { getPath: () => fixture().userData };
export const ipcMain = {
  handle(channel, handler) { fixture().handlers.set(channel, handler); },
  broadcast(channel, payload) { fixture().broadcasts.push({ channel, payload }); },
};
export const logger = { error() {}, warn() {}, info() {} };
export const clipboard = { writeText() {} };
export const shell = { openExternal: async () => {} };
`;

const googleStub = `
const fixture = () => globalThis.__agendaFixture;
const key = (listId, taskId) => listId + ":" + taskId;
export async function getTaskInList(listId, taskId) {
  if (!fixture().tasks.has(key(listId, taskId))) throw new Error("missing task");
}
export async function listEventsBetweenWithCoverage(start, end) {
  fixture().calls.calendarRanges.push({ start: new Date(start), end: new Date(end) });
  if (fixture().googleCalendarError) throw fixture().googleCalendarError();
  return { items: fixture().calendarItems, coverage: { complete: true, loaded: fixture().calendarItems.length } };
}
export async function createAgendaEvent(input, requestId) {
  const state = fixture();
  state.calls.creates += 1;
  if (state.googleCalendarError) throw state.googleCalendarError();
  if (state.failCreateOnce) { state.failCreateOnce = false; throw new Error("synthetic transient remote failure"); }
  const id = "event-" + requestId;
  state.remoteEvents.set(requestId, { id, input });
  if (state.failNextWrite === "after-event") state.failNextWrite = true;
  return { id };
}
export async function findAgendaEvent(requestId) {
  fixture().calls.finds += 1;
  if (fixture().googleCalendarError) throw fixture().googleCalendarError();
  return fixture().remoteEvents.get(requestId) ?? null;
}
export async function listTasksWithCoverage() { return { items: [], coverage: { complete: true, loaded: 0 } }; }
export async function listTaskLists() { return []; }
export async function createEvent() {}
export async function createTask() {}
export async function listCalendars() { return { calendars: [], limited: false }; }
export function clearCalendarListCache() {}
export async function listCompletedTasks() { return fixture().completedTasks ?? []; }
export async function setTaskCompleted() {}
`;

const gmailStub = `
export async function getGmailStatus() { return { connected: false, email: null, rejected: false }; }
export async function connectGmail() {}
export async function disconnectGmail() {}
export async function createReplyDraft() { return { draftId: "draft" }; }
export async function getMessage() { throw new Error("unexpected Gmail read"); }
export async function getMessageBody() { return ""; }
export async function listInbox() { return []; }
export async function modifyMessage() {}
export async function searchRelatedMail() { return []; }
`;

const authStub = `
const fixture = () => globalThis.__agendaFixture;
export const GOOGLE_REDIRECT_URI = "https://example.test/callback";
export class GoogleAuthError extends Error { constructor(reason, message) { super(message); this.reason = reason; } }
fixture().authError = (reason, message) => new GoogleAuthError(reason, message);
export async function getGoogleStatus() { return { hasCredentials: true, connected: fixture().googleConnected, email: fixture().email, clientIdHint: null, missingAccess: [] }; }
export async function clearGoogleCredentials() {}
export async function authorizeGoogle() { await fixture().onAuthorize?.(); return { accessToken: "fixture" }; }
export async function completeGoogleSignIn() { await fixture().onConnect?.(); }
export async function disconnectGoogle() {}
export async function saveGoogleCredentials() {}
`;

const remindersStub = `
const fixture = () => globalThis.__agendaFixture;
export async function getReminder(ref) {
  if (!fixture().reminders.has(ref)) throw new Error("missing reminder");
  return { googleData: fixture().googleReminders?.has(ref) ?? false };
}
export async function getRemindersAccess() { await fixture().beforeRemindersAccess?.(); return "full-access"; }
export async function createReminder(input) { (fixture().createdReminders ??= []).push(input); }
export async function listCompletedReminders() { return fixture().completedReminders ?? []; }
export async function listReminders() { return []; }
export async function listReminderLists() { return []; }
export async function openRemindersPrivacySettings() {}
export async function requestRemindersAccess() { return "full-access"; }
export async function setReminderCompleted() {}
`;

/** EventKit behind the fixture: off until a test grants access. Null means Calendar's default. */
const appleCalendarStub = `
import { NoReplyError } from "./main/platform/no-reply-error.ts";
const fixture = () => globalThis.__agendaFixture;
export async function getCalendarAccess() { return fixture().macAccess; }
export async function requestCalendarAccess() { return fixture().macAccess; }
export async function openCalendarPrivacySettings() {}
export async function getMacCalendars() { return { access: fixture().macAccess, calendars: [] }; }
export async function listCalendarEvents(options) {
  const state = fixture();
  const mac = state.macAccess === "full-access" ? state.macEvents.filter((event) => !event.hidden) : [];
  try {
    const google = await options.google();
    return { state: "ok", items: [...google.items, ...mac], coverage: google.coverage };
  } catch (error) {
    if (!options.authReason(error)) throw error;
    if (state.macAccess !== "full-access") return { state: options.authReason(error) };
    return { state: "ok", items: mac, coverage: { complete: true, loaded: mac.length } };
  }
}
export async function createAppleEvent(input, calendarId) {
  const state = fixture();
  state.macCalls.creates.push({ input, calendarId: calendarId ?? null });
  const failure = state.failMacCreateOnce;
  state.failMacCreateOnce = null;
  if (failure === "before") throw new Error("synthetic EventKit failure");
  const event = { calendarId: calendarId ?? "apple:default", id: "ek-" + state.macCalls.creates.length,
    title: input.title, allDay: false, provider: "apple",
    start: input.date + "T" + input.startTime + ":00-07:00", end: input.date + "T" + input.endTime + ":00-07:00" };
  state.macEvents.push(event);
  if (failure === "after") throw new NoReplyError(new Error("synthetic EventKit timeout"));
  if (state.failNextWrite === "after-event") state.failNextWrite = true;
  return { calendarId: event.calendarId, eventId: event.id };
}
export async function findAppleEvent(input, calendarId) {
  const state = fixture();
  state.macCalls.finds.push(calendarId);
  const found = state.macEvents.find((event) => (calendarId === null || event.calendarId === calendarId) &&
    event.title === input.title && event.start.startsWith(input.date + "T" + input.startTime));
  return found ? { calendarId: found.calendarId, eventId: found.id } : null;
}
`;

const settingsStub = `export async function getSettings() { return globalThis.__agendaFixture.settings; }`;

const fileStoreStub = `
import * as fs from "node:fs/promises";
import * as path from "node:path";
const fixture = () => globalThis.__agendaFixture;
export async function readFileIfExists(target) {
  try { return await fs.readFile(target); } catch (error) { if (error && error.code === "ENOENT") return null; throw error; }
}
export async function writeFileAtomic(target, data) {
  const state = fixture();
  if (state.failNextWrite === true) { state.failNextWrite = false; throw new Error("synthetic local write failure"); }
  await fs.mkdir(path.dirname(target), { recursive: true });
  const tmp = target + ".test.tmp";
  await fs.writeFile(tmp, data, { mode: 0o600 });
  await fs.rename(tmp, target);
}
export function createSerialQueue() {
  let tail = Promise.resolve();
  return (operation) => { const run = tail.then(operation, operation); tail = run.catch(() => undefined); return run; };
}
`;

function providerPlugin() {
  const stubs = new Map([
    ["dayboard:platform", backendStub],
    ["../services/google-api.js", googleStub],
    ["../services/gmail-imap.js", gmailStub],
    ["../services/google-auth.js", authStub],
    ["../services/apple-reminders.js", remindersStub],
    ["../services/apple-calendar.js", appleCalendarStub],
    ["../services/settings-store.js", settingsStub],
    ["./file-store.js", fileStoreStub],
  ]);
  return {
    name: "agenda-offline-fixtures",
    setup(buildApi) {
      buildApi.onResolve({ filter: /.*/ }, (args) => {
        if (stubs.has(fixtureImport(args.path)))
          return { path: fixtureImport(args.path), namespace: "agenda-fixture" };
        return undefined;
      });
      buildApi.onLoad({ filter: /.*/, namespace: "agenda-fixture" }, (args) => ({
        contents: stubs.get(args.path),
        loader: "js",
        resolveDir: root,
      }));
    },
  };
}

async function loadHarness(state) {
  globalThis.__agendaFixture = state;
  const result = await build({
    entryPoints: [path.join(root, "main/handlers/productivity.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [providerPlugin()],
    logLevel: "silent",
  });
  const source = `${result.outputFiles[0].text}\n// bundle-${bundleSequence++}`;
  const url = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  const module = await import(url);
  module.registerProductivityHandlers();
  state.accountInvalidations = 0;
  module.onAccountsChanged(() => {
    state.accountInvalidations++;
  });
  return async (channel, payload) => {
    const handler = state.handlers.get(channel);
    assert.ok(handler, `missing handler ${channel}`);
    if (channel.startsWith("agenda:") && !channel.startsWith("agenda:get")) {
      payload = { expectedScope: await state.handlers.get("agenda:getScope")({}), ...payload };
    }
    return handler({}, payload);
  };
}

async function withFixture(run) {
  const userData = await mkdtemp(path.join(os.tmpdir(), "dashboard-agenda-test-"));
  try {
    return await run(fixture(userData), userData);
  } finally {
    delete globalThis.__agendaFixture;
    await rm(userData, { recursive: true, force: true });
  }
}

test("stale or unresolved account scope cannot save relationships or complete items", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const scope = await invoke("agenda:getScope");
    await invoke("agenda:setFocus", { focusKeys: ["task:list-1:task-1"] });
    state.email = "second@example.test";
    await assert.rejects(
      invoke("agenda:setFocus", { focusKeys: [], expectedScope: scope }),
      /account changed/,
    );
    await assert.rejects(
      invoke("tasks:setCompleted", {
        listId: "list-1",
        taskId: "task-1",
        completed: true,
        expectedScope: scope,
      }),
      /account changed/,
    );
    await assert.rejects(
      invoke("reminders:setCompleted", {
        ref: "reminder-1",
        completed: true,
        expectedScope: scope,
      }),
      /account changed/,
    );
    state.email = null;
    await assert.rejects(invoke("agenda:getScope"), /identity is still loading/);
    await assert.rejects(invoke("agenda:setFocus", { focusKeys: [] }), /identity is still loading/);
  });
});

const requestId = "11111111-1111-4111-8111-111111111111";
function blockInput(overrides = {}) {
  return {
    requestId,
    task: { key: "task:list-1:task-1", source: "tasks", listId: "list-1", taskId: "task-1" },
    title: "Invented planning block",
    date: "2027-03-14",
    startTime: "09:00",
    endTime: "09:30",
    timeZone: "America/Los_Angeles",
    ...overrides,
  };
}

test("calendar:listRange covers selected local dates across Los Angeles DST and Tokyo", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const previous = process.env.TZ;
    try {
      process.env.TZ = "America/Los_Angeles";
      await invoke("calendar:listRange", { startDate: "2026-03-08", days: 1 });
      const la = state.calls.calendarRanges.at(-1);
      assert.equal(la.start.getHours(), 0);
      assert.equal(la.end.getHours(), 0);
      assert.equal(la.end.getDate(), 9);
      assert.equal(la.end.getTime() - la.start.getTime(), 23 * 60 * 60 * 1000);

      process.env.TZ = "Asia/Tokyo";
      await invoke("calendar:listRange", { startDate: "2026-03-08", days: 1 });
      const tokyo = state.calls.calendarRanges.at(-1);
      assert.equal(tokyo.start.getHours(), 0);
      assert.equal(tokyo.end.getHours(), 0);
      assert.equal(tokyo.end.getDate(), 9);
      assert.equal(tokyo.end.getTime() - tokyo.start.getTime(), 24 * 60 * 60 * 1000);
    } finally {
      process.env.TZ = previous;
    }
  });
});

test("agenda focus is durable and isolated by account scope", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    await invoke("agenda:setFocus", { focusKeys: ["task:list-1:task-1"] });
    state.email = "other@example.test";
    assert.deepEqual((await invoke("agenda:getState")).state, {
      focusKeys: [],
      duplicateLinks: [],
      scheduledBlocks: [],
    });
    await invoke("agenda:setFocus", { focusKeys: ["reminder:reminder-1"] });
    state.email = "agenda@example.test";

    const afterRestart = await loadHarness(state);
    assert.deepEqual((await afterRestart("agenda:getState")).state.focusKeys, [
      "task:list-1:task-1",
    ]);
    const saved = JSON.parse(
      await readFile(path.join(state.userData, "agenda-state.json"), "utf8"),
    );
    assert.equal(Object.keys(saved.accounts).length, 2);
  });
});

test("agenda block is idempotent, linked, and only reaches synthetic providers", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const first = await invoke("agenda:createBlock", blockInput());
    const retry = await invoke("agenda:createBlock", blockInput());
    assert.deepEqual(retry, first);
    assert.equal(state.calls.creates, 1);
    assert.equal(state.remoteEvents.size, 1);
    assert.deepEqual((await invoke("agenda:getState")).state.scheduledBlocks, [first]);
    assert.ok(state.broadcasts.some((event) => event.channel === "data:changed"));
  });
});

test("a transient synthetic remote error leaves a retryable request without duplicates", async () => {
  await withFixture(async (state) => {
    state.failCreateOnce = true;
    const invoke = await loadHarness(state);
    await assert.rejects(
      invoke("agenda:createBlock", blockInput()),
      /synthetic transient remote failure/,
    );
    const block = await invoke("agenda:createBlock", blockInput());
    assert.equal(state.calls.creates, 2);
    assert.equal(state.remoteEvents.size, 1);
    assert.equal((await invoke("agenda:getState")).state.scheduledBlocks[0].eventId, block.eventId);
  });
});

test("calendar conflicts release the pending reservation deterministically", async () => {
  await withFixture(async (state) => {
    state.calendarItems = [
      {
        id: "fixture-conflict",
        title: "Fixture meeting",
        start: "2027-03-14T09:00:00-07:00",
        end: "2027-03-14T10:00:00-07:00",
        allDay: false,
      },
    ];
    const invoke = await loadHarness(state);
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /overlaps/);
    state.calendarItems = [];
    await invoke("agenda:createBlock", blockInput());
    assert.equal(state.calls.creates, 1);
  });
});

test("a local save failure after event creation recovers from the persisted request marker", async () => {
  await withFixture(async (state) => {
    state.failNextWrite = "after-event";
    const invoke = await loadHarness(state);
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /may exist/);
    const block = await invoke("agenda:createBlock", blockInput());
    assert.equal(state.calls.creates, 1);
    assert.equal(state.remoteEvents.size, 1);
    assert.equal((await invoke("agenda:getState")).state.scheduledBlocks[0].eventId, block.eventId);
  });
});

const reminderTask = {
  key: "reminder:stable-1",
  source: "reminders",
  identity: "stable-1",
  ref: "reminder-1",
};

/** Google isn't connected, and the Mac's calendars are allowed. */
function useMacOnly(state) {
  state.googleConnected = false;
  state.email = null;
  state.macAccess = "full-access";
  state.googleCalendarError = () => state.authError("not-connected", "Google isn't connected.");
}

test("a calendar block goes to the calendar chosen for new events, not always Google", async () => {
  await withFixture(async (state) => {
    state.macAccess = "full-access";
    state.settings.calendar.newEvents = "apple:home";
    const invoke = await loadHarness(state);
    const block = await invoke("agenda:createBlock", blockInput({ notes: "Bring the draft" }));
    assert.equal(state.calls.creates, 0, "Google Calendar was not written to");
    assert.deepEqual(state.macCalls.creates, [
      {
        calendarId: "apple:home",
        input: {
          title: "Invented planning block",
          date: "2027-03-14",
          startTime: "09:00",
          endTime: "09:30",
          timeZone: "America/Los_Angeles",
          notes: "Bring the draft",
        },
      },
    ]);
    assert.equal(block.eventId, "ek-1");
    assert.deepEqual((await invoke("agenda:getState")).state.scheduledBlocks, [block]);
    assert.deepEqual(await invoke("agenda:createBlock", blockInput()), block);
    assert.equal(state.macCalls.creates.length, 1);
    assert.ok(state.broadcasts.some((event) => event.channel === "data:changed"));
  });
});

test("without Google, a calendar block goes to the Mac's default calendar", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    await invoke("agenda:createBlock", blockInput({ task: reminderTask }));
    assert.equal(state.macCalls.creates[0].calendarId, null);
    assert.equal(state.calls.creates, 0);
    assert.equal(state.calls.finds, 0);
  });
});

test("a calendar block stays on Google when that is the choice, even with Mac access", async () => {
  for (const newEvents of ["", "google"])
    await withFixture(async (state) => {
      state.macAccess = "full-access";
      state.settings.calendar.newEvents = newEvents;
      const invoke = await loadHarness(state);
      await invoke("agenda:createBlock", blockInput());
      assert.equal(state.calls.creates, 1);
      assert.equal(state.macCalls.creates.length, 0);
    });
});

test("an unavailable calendar choice is refused and leaves nothing pending", async () => {
  await withFixture(async (state) => {
    state.settings.calendar.newEvents = "apple:home";
    const invoke = await loadHarness(state);
    await assert.rejects(
      invoke("agenda:createBlock", blockInput()),
      /needs access to your iCloud calendars/,
    );
    assert.equal(state.calls.creates, 0);
    state.settings.calendar.newEvents = "google";
    await invoke("agenda:createBlock", blockInput());
    assert.equal(state.calls.creates, 1);
    assert.equal(state.macCalls.finds.length, 0);
  });
});

test("retrying an iCloud block that was saved but not confirmed links it instead of adding another", async () => {
  for (const [newEvents, searched] of [
    ["apple:home", "apple:home"],
    ["", null],
  ])
    await withFixture(async (state) => {
      const invoke = await loadHarness(state);
      useMacOnly(state);
      state.settings.calendar.newEvents = newEvents;
      const input = blockInput({ task: reminderTask });
      state.failMacCreateOnce = "after";
      await assert.rejects(invoke("agenda:createBlock", input), /EventKit timeout/);
      assert.deepEqual(state.macCalls.finds, [], "a first attempt never adopts another event");
      // Quitting and reopening keeps the request and where it went.
      const reopened = await loadHarness(state);
      const block = await reopened("agenda:createBlock", input);
      assert.equal(block.eventId, "ek-1");
      assert.equal(state.macCalls.creates.length, 1);
      assert.deepEqual(state.macCalls.finds, [searched]);
    });
});

test("a local save failure after an iCloud event is created recovers it", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.failNextWrite = "after-event";
    const input = blockInput({ task: reminderTask });
    await assert.rejects(invoke("agenda:createBlock", input), /may exist/);
    assert.equal((await invoke("agenda:createBlock", input)).eventId, "ek-1");
    assert.equal(state.macCalls.creates.length, 1);
  });
});

test("an iCloud create that failed outright is made again on retry", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    const input = blockInput({ task: reminderTask });
    state.failMacCreateOnce = "before";
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit failure/);
    await invoke("agenda:createBlock", input);
    assert.equal(state.macEvents.length, 1);
  });
});

test("a refused retry still finds the event an unanswered first try added", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    const input = blockInput({ task: reminderTask });
    state.failMacCreateOnce = "after";
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit timeout/);
    // Calendar doesn't list the new event yet, and then refuses a second one.
    const added = state.macEvents.splice(0);
    state.failMacCreateOnce = "before";
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit failure/);
    state.macEvents.push(...added);
    assert.equal((await invoke("agenda:createBlock", input)).eventId, "ek-1");
    assert.equal(state.macEvents.length, 1);
  });
});

test("a first attempt reports an event already at that time instead of adopting it", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.macEvents.push({
      calendarId: "apple:home",
      id: "mine",
      title: "Invented planning block",
      allDay: false,
      start: "2027-03-14T09:00:00-07:00",
      end: "2027-03-14T09:30:00-07:00",
    });
    const input = blockInput({ task: reminderTask });
    await assert.rejects(invoke("agenda:createBlock", input), /overlaps/);
    // The refusal released the request, so a second try is a first attempt again.
    await assert.rejects(invoke("agenda:createBlock", input), /overlaps/);
    assert.equal(state.macCalls.creates.length, 0);
    assert.deepEqual(state.macCalls.finds, []);
  });
});

test("an iCloud retry without Calendar access is refused instead of adding a second event", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.settings.calendar.newEvents = "apple:home";
    state.failMacCreateOnce = "after";
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /EventKit timeout/);

    // Without access EventKit lists nothing, which would read as "the first attempt failed".
    state.macAccess = "denied";
    state.settings.calendar.newEvents = "google";
    await assert.rejects(
      invoke("agenda:createBlock", blockInput()),
      /may already be on your iCloud calendar/,
    );
    assert.equal(state.calls.creates, 0);

    state.macAccess = "full-access";
    assert.equal((await invoke("agenda:createBlock", blockInput())).eventId, "ek-1");
    assert.equal(state.calls.creates, 0);
  });
});

test("a Google task planned on an iCloud calendar stays marked as Google data", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.settings.calendar.newEvents = "apple:home";
    const day = { startDate: "2027-03-14", days: 1 };
    const marks = async (call) =>
      (await call("calendar:listRange", day)).items.map((item) => item.fromGoogleTask ?? false);

    const block = await invoke("agenda:createBlock", blockInput());
    await invoke(
      "agenda:createBlock",
      blockInput({
        requestId: "22222222-2222-4222-8222-222222222222",
        task: reminderTask,
        startTime: "11:00",
        endTime: "11:30",
      }),
    );
    assert.deepEqual(await marks(invoke), [true, false], "only the Google task is marked");

    // Removing DayBoard's link leaves the event, and its text, on the calendar.
    await invoke("agenda:removeScheduledBlock", { taskKey: block.taskKey, eventId: block.eventId });
    assert.deepEqual(await marks(invoke), [true, false]);
    // It holds after a restart and for whichever account is signed in.
    state.email = "second@example.test";
    assert.deepEqual(await marks(await loadHarness(state)), [true, false]);
  });
});

test("a planned Google task is marked even when its iCloud event was never confirmed", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.settings.calendar.newEvents = "apple:home";
    state.macEvents.push({
      id: "other",
      provider: "apple",
      title: "Dentist",
      start: "2027-03-14T14:00:00-07:00",
      end: "2027-03-14T15:00:00-07:00",
    });
    state.failMacCreateOnce = "after";
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /EventKit timeout/);
    const reopened = await loadHarness(state);
    const { items } = await reopened("calendar:listRange", { startDate: "2027-03-14", days: 1 });
    assert.deepEqual(
      items.map((item) => [item.title, item.fromGoogleTask ?? false]),
      [
        ["Dentist", false],
        ["Invented planning block", true],
      ],
    );
  });
});

test("a reminder that holds Google data keeps its mark when planned on an iCloud calendar", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    const marks = async (call) =>
      (await call("calendar:listRange", { startDate: "2027-03-14", days: 1 })).items.map(
        (item) => item.fromGoogleTask ?? false,
      );
    // The ordinary case: saved on the first try.
    await invoke("agenda:createBlock", blockInput({ task: reminderTask }));
    assert.deepEqual(await marks(await loadHarness(state)), [true]);
    state.macEvents.length = 0;

    // Calendar saved the event but the reply was lost, so there is no ID to recognize it by.
    state.failMacCreateOnce = "after";
    const input = blockInput({
      requestId: "22222222-2222-4222-8222-222222222222",
      task: reminderTask,
      title: "Second planning block",
      startTime: "11:00",
      endTime: "11:30",
    });
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit timeout/);
    assert.deepEqual(await marks(await loadHarness(state)), [true]);
    await invoke("agenda:createBlock", input);
    assert.equal(state.macEvents.length, 1);
    assert.deepEqual(await marks(await loadHarness(state)), [true]);
  });
});

test("an unconfirmed planned event stays marked after it is moved and renamed", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    const marks = async () => {
      const call = await loadHarness(state);
      const { items } = await call("calendar:listRange", { startDate: "2027-03-14", days: 1 });
      return items.map((item) => item.fromGoogleTask ?? false);
    };
    state.failMacCreateOnce = "after";
    await assert.rejects(
      invoke("agenda:createBlock", blockInput({ task: reminderTask })),
      /EventKit timeout/,
    );
    const [event] = state.macEvents;
    event.start = event.start.replace("2027-03-14", "2027-03-15");
    event.end = event.end.replace("2027-03-14", "2027-03-15");
    assert.deepEqual(await marks(), [true]);
    event.title = "Renamed";
    assert.deepEqual(await marks(), [true]);
  });
});

test("a planned event whose link couldn't be saved stays marked after it is renamed", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    state.failNextWrite = "after-event";
    await assert.rejects(
      invoke("agenda:createBlock", blockInput({ task: reminderTask })),
      /source link could not be saved/,
    );
    state.macEvents[0].title = "Renamed";
    const marks = async (call) =>
      (await call("calendar:listRange", { startDate: "2027-03-14", days: 1 })).items.map(
        (item) => item.fromGoogleTask ?? false,
      );
    assert.deepEqual(await marks(invoke), [true]);
    // The next save includes it, so it holds after a restart.
    await invoke("agenda:setFocus", { scope: await invoke("agenda:getScope"), focusKeys: [] });
    assert.deepEqual(await marks(await loadHarness(state)), [true]);
  });
});

test("a planned event is marked when DayBoard crashed before hearing that it was added", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    state.failMacCreateOnce = "after";
    await assert.rejects(
      invoke("agenda:createBlock", blockInput({ task: reminderTask })),
      /EventKit timeout/,
    );
    // A crash leaves only the block, saved before the event was added.
    const file = path.join(state.userData, "agenda-state.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    for (const account of Object.values(saved.accounts)) account.googleTaskEvents = [];
    await writeFile(file, JSON.stringify(saved));
    const call = await loadHarness(state);
    const { items } = await call("calendar:listRange", { startDate: "2027-03-14", days: 1 });
    assert.deepEqual(
      items.map((item) => item.fromGoogleTask),
      [true],
    );
    // Once seen it is known by its ID, so renaming it doesn't unmark it, now or after a restart.
    state.macEvents[0].title = "Renamed";
    for (const open of [call, await loadHarness(state)]) {
      const renamed = await open("calendar:listRange", { startDate: "2027-03-14", days: 1 });
      assert.deepEqual(
        renamed.items.map((item) => item.fromGoogleTask),
        [true],
      );
    }
  });
});

test("adding a block doesn't mark the user's own event with its title for good", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    const input = blockInput({ task: reminderTask });
    state.macEvents.push({
      id: "own",
      provider: "apple",
      title: input.title,
      allDay: false,
      start: "2027-03-14T18:00:00-07:00",
      end: "2027-03-14T19:00:00-07:00",
    });
    // Checking the time lists the calendar while the block is still being added.
    await invoke("agenda:createBlock", input);
    for (const open of [invoke, await loadHarness(state)]) {
      const { items } = await open("calendar:listRange", { startDate: "2027-03-14", days: 1 });
      assert.deepEqual(
        items.map((item) => [item.id, item.fromGoogleTask ?? false]),
        [
          ["own", false],
          ["ek-1", true],
        ],
      );
    }
  });
});

test("a block that isn't added doesn't mark the user's own events with its title", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    const input = blockInput({ task: reminderTask });
    const own = (start, end) => {
      state.macEvents = [
        {
          calendarId: "apple:home",
          id: "own",
          title: input.title,
          allDay: false,
          provider: "apple",
          start: `2027-03-14T${start}:00-07:00`,
          end: `2027-03-14T${end}:00-07:00`,
        },
      ];
    };
    const marks = async () => {
      const call = await loadHarness(state);
      const { items } = await call("calendar:listRange", { startDate: "2027-03-14", days: 1 });
      return items.map((item) => item.fromGoogleTask ?? false);
    };
    // Calendar refused it.
    own("18:00", "19:00");
    state.failMacCreateOnce = "before";
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit failure/);
    assert.deepEqual(await marks(), [false]);
    // Their own event already has that time.
    own(input.startTime, input.endTime);
    await assert.rejects(invoke("agenda:createBlock", input), /overlaps/);
    assert.deepEqual(await marks(), [false]);
  });
});

test("an event added from an answer given with Google data is marked on an iCloud calendar", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    const add = (title, startTime, extra) =>
      invoke("calendar:create", {
        title,
        date: "2027-03-14",
        startTime,
        endTime: startTime.replace(":00", ":30"),
        timeZone: "America/Los_Angeles",
        ...extra,
      });
    const marks = async (call) =>
      (await call("calendar:listRange", { startDate: "2027-03-14", days: 1 })).items.map((item) => [
        item.title,
        item.fromGoogleTask ?? false,
      ]);
    await add("Typed", "09:00");
    await add("From an answer", "10:00", { googleData: true });
    const expected = [
      ["Typed", false],
      ["From an answer", true],
    ];
    assert.deepEqual(await marks(invoke), expected);
    assert.deepEqual(await marks(await loadHarness(state)), expected, "it holds after a restart");

    // The event exists, so a failed save must not look like a failed add. The mark still counts.
    state.failNextWrite = true;
    await add("Unsaved", "11:00", { googleData: true });
    assert.equal(state.failNextWrite, false, "the save was tried");
    expected.push(["Unsaved", true]);
    assert.deepEqual(await marks(invoke), expected);
    // The next save, for whichever account, includes it.
    state.googleCalendarError = undefined;
    state.googleConnected = true;
    state.email = "person@example.test";
    await invoke("agenda:setFocus", { scope: await invoke("agenda:getScope"), focusKeys: [] });
    assert.deepEqual(await marks(await loadHarness(state)), expected);
  });
});

test("an added event whose save was never confirmed is marked when it may hold Google data", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    const add = (title, extra) =>
      invoke("calendar:create", {
        title,
        date: "2027-03-14",
        startTime: "09:00",
        endTime: "09:30",
        timeZone: "America/Los_Angeles",
        ...extra,
      });
    for (const [title, extra] of [
      ["Typed", {}],
      ["From an answer", { googleData: true }],
    ]) {
      state.failMacCreateOnce = "after";
      await assert.rejects(add(title, extra), /EventKit timeout/);
    }
    // Adding it again marks the second copy without unmarking the first.
    await add("From an answer", { googleData: true });
    for (const call of [invoke, await loadHarness(state)])
      assert.deepEqual(
        (await call("calendar:listRange", { startDate: "2027-03-14", days: 1 })).items.map(
          (item) => [item.title, item.fromGoogleTask ?? false],
        ),
        [
          ["Typed", false],
          ["From an answer", true],
          ["From an answer", true],
        ],
      );
    // Once seen it is known by its ID, so a new title doesn't unmark it.
    for (const event of state.macEvents) event.title = "Renamed";
    const { items } = await (
      await loadHarness(state)
    )("calendar:listRange", { startDate: "2027-03-14", days: 1 });
    assert.deepEqual(
      items.map((item) => item.fromGoogleTask ?? false),
      [false, true, true],
    );
  });
});

test("an add that Calendar refused doesn't mark the user's own events with that title", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    const gym = {
      title: "Gym",
      date: "2027-03-14",
      startTime: "09:00",
      endTime: "09:30",
      timeZone: "America/Los_Angeles",
    };
    await invoke("calendar:create", gym);
    state.failMacCreateOnce = "before";
    await assert.rejects(
      invoke("calendar:create", { ...gym, googleData: true }),
      /EventKit failure/,
    );
    for (const call of [invoke, await loadHarness(state)]) {
      const { items } = await call("calendar:listRange", { startDate: "2027-03-14", days: 1 });
      assert.deepEqual(
        items.map((item) => [item.title, item.fromGoogleTask ?? false]),
        [["Gym", false]],
      );
    }
  });
});

test("changing where new events go between attempts neither duplicates nor misplaces the block", async () => {
  await withFixture(async (state) => {
    state.macAccess = "full-access";
    const invoke = await loadHarness(state);
    // Google saved it, but the reply was lost: the earlier event is linked.
    state.failNextWrite = "after-event";
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /may exist/);
    state.settings.calendar.newEvents = "apple:home";
    const linked = await invoke("agenda:createBlock", blockInput());
    assert.equal(linked.eventId, `event-${requestId}`);
    assert.equal(state.macCalls.creates.length, 0);

    // Google saved nothing: the retry goes to the new choice, and so does its own recovery.
    const later = blockInput({
      requestId: "22222222-2222-4222-8222-222222222222",
      startTime: "11:00",
      endTime: "11:30",
    });
    state.settings.calendar.newEvents = "google";
    state.failCreateOnce = true;
    await assert.rejects(invoke("agenda:createBlock", later), /transient remote failure/);
    state.settings.calendar.newEvents = "apple:home";
    state.failMacCreateOnce = "after";
    await assert.rejects(invoke("agenda:createBlock", later), /EventKit timeout/);
    const block = await invoke("agenda:createBlock", later);
    assert.equal(block.eventId, "ek-1");
    assert.equal(state.macCalls.creates.length, 1);
  });
});

test("a slot left pending while signed out of Google can go to iCloud", async () => {
  await withFixture(async (state) => {
    useMacOnly(state);
    state.googleCalendarError = () => state.authError("not-connected", "No Google Calendar.");
    const input = blockInput({ task: reminderTask });
    const pending = {
      requestId,
      taskKey: reminderTask.key,
      date: input.date,
      startTime: input.startTime,
      endTime: input.endTime,
    };
    const stored = { focusKeys: [], duplicateLinks: [], scheduledBlocks: [] };
    await writeFile(
      path.join(state.userData, "agenda-state.json"),
      JSON.stringify({ version: 2, accounts: { local: { ...stored, pendingBlocks: [pending] } } }),
    );
    const invoke = await loadHarness(state);
    assert.equal((await invoke("agenda:createBlock", input)).eventId, "ek-1");
    assert.equal(state.calls.creates, 0);
  });
});

test("losing Google Calendar access doesn't add a block that may already be there to iCloud", async () => {
  for (const [reason, connected] of [
    ["not-connected", false],
    ["not-granted", true],
  ])
    await withFixture(async (state) => {
      const invoke = await loadHarness(state);
      state.macAccess = "full-access";
      // Google added it, but its link couldn't be saved.
      state.failNextWrite = "after-event";
      const input = blockInput({ task: reminderTask });
      await assert.rejects(invoke("agenda:createBlock", input), /may exist/);

      state.googleConnected = connected;
      state.googleCalendarError = () => state.authError(reason, "No Google Calendar.");
      state.settings.calendar.newEvents = "apple:home";
      await assert.rejects(
        invoke("agenda:createBlock", input),
        /may already be on your Google Calendar/,
      );
      assert.equal(state.macCalls.creates.length, 0);

      // With access back, the retry links the event that is there.
      state.googleConnected = true;
      state.googleCalendarError = null;
      const block = await invoke("agenda:createBlock", input);
      assert.equal(block.eventId, `event-${requestId}`);
      assert.equal(state.macCalls.creates.length, 0);
    });
});

test("a block Google refused for lack of access can go to iCloud", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.settings.calendar.newEvents = "google";
    state.googleCalendarError = () => state.authError("not-granted", "No Google Calendar.");
    const input = blockInput({ task: reminderTask });
    await assert.rejects(invoke("agenda:createBlock", input), /No Google Calendar/);
    assert.equal(state.calls.creates, 1);
    state.settings.calendar.newEvents = "apple:home";
    assert.equal((await invoke("agenda:createBlock", input)).eventId, "ek-1");
  });
});

test("a retry that Google refuses still goes to iCloud when that is chosen again", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.settings.calendar.newEvents = "apple:home";
    state.failMacCreateOnce = "after";
    const input = blockInput({ task: reminderTask });
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit timeout/);
    // Calendar never added it, and Google can't either.
    state.macEvents.length = 0;
    state.settings.calendar.newEvents = "google";
    state.googleCalendarError = () => state.authError("not-granted", "No Google Calendar.");
    await assert.rejects(invoke("agenda:createBlock", input), /No Google Calendar/);
    state.settings.calendar.newEvents = "apple:home";
    assert.equal((await invoke("agenda:createBlock", input)).eventId, "ek-2");
  });
});

test("a block neither calendar added doesn't mark the user's own event after a restart", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.googleReminders = new Set([reminderTask.ref]);
    const input = blockInput({ task: reminderTask });
    state.macEvents.push({
      id: "own",
      provider: "apple",
      title: input.title,
      allDay: false,
      start: "2027-03-14T18:00:00-07:00",
      end: "2027-03-14T19:00:00-07:00",
    });
    state.failCreateOnce = true;
    await assert.rejects(invoke("agenda:createBlock", input), /transient/);
    state.settings.calendar.newEvents = "apple:home";
    state.failMacCreateOnce = "before";
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit failure/);
    const reopened = await loadHarness(state);
    const { items } = await reopened("calendar:listRange", { startDate: "2027-03-14", days: 1 });
    assert.deepEqual(
      items.map((item) => item.fromGoogleTask ?? false),
      [false],
    );
  });
});

test("a retried block is recognized by the title its event got", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    state.macAccess = "full-access";
    state.googleReminders = new Set([reminderTask.ref]);
    state.failCreateOnce = true;
    const input = blockInput({ task: reminderTask });
    await assert.rejects(invoke("agenda:createBlock", input), /transient/);
    // The reminder is renamed, then the retry adds it to iCloud and DayBoard crashes.
    state.settings.calendar.newEvents = "apple:home";
    state.failMacCreateOnce = "after";
    await assert.rejects(
      invoke("agenda:createBlock", { ...input, title: "New title" }),
      /EventKit timeout/,
    );
    const file = path.join(state.userData, "agenda-state.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    for (const account of Object.values(saved.accounts)) account.googleTaskEvents = [];
    await writeFile(file, JSON.stringify(saved));
    const reopened = await loadHarness(state);
    const { items } = await reopened("calendar:listRange", { startDate: "2027-03-14", days: 1 });
    assert.deepEqual(
      items.map((item) => [item.title, item.fromGoogleTask ?? false]),
      [["New title", true]],
    );
  });
});

test("a refused retry keeps the title of the event an earlier try may have added", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    useMacOnly(state);
    state.googleReminders = new Set([reminderTask.ref]);
    state.failMacCreateOnce = "after";
    const input = blockInput({ task: reminderTask });
    await assert.rejects(invoke("agenda:createBlock", input), /EventKit timeout/);
    // DayBoard crashed, so only the pending block knows the event, and its calendar is hidden.
    const file = path.join(state.userData, "agenda-state.json");
    const saved = JSON.parse(await readFile(file, "utf8"));
    for (const account of Object.values(saved.accounts)) account.googleTaskEvents = [];
    await writeFile(file, JSON.stringify(saved));
    state.macEvents[0].hidden = true;
    const reopened = await loadHarness(state);
    state.failMacCreateOnce = "before";
    await assert.rejects(
      reopened("agenda:createBlock", { ...input, title: "New title" }),
      /EventKit failure/,
    );
    state.macEvents[0].hidden = false;
    const { items } = await reopened("calendar:listRange", { startDate: "2027-03-14", days: 1 });
    assert.deepEqual(
      items.map((item) => [item.title, item.fromGoogleTask ?? false]),
      [[input.title, true]],
    );
  });
});

test("a Google lookup that fails does not hold the slot or hide the error", async () => {
  await withFixture(async (state) => {
    state.macAccess = "full-access";
    const invoke = await loadHarness(state);
    state.googleCalendarError = () => new Error("Google Calendar is down");
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /is down/);
    const saved = JSON.parse(
      await readFile(path.join(state.userData, "agenda-state.json"), "utf8"),
    );
    assert.deepEqual(Object.values(saved.accounts)[0].pendingBlocks, []);

    // After a create whose outcome is unknown, the same failure keeps the request.
    state.googleCalendarError = null;
    state.failCreateOnce = true;
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /transient/);
    state.googleCalendarError = () => new Error("Google Calendar is down");
    state.settings.calendar.newEvents = "apple:home";
    await assert.rejects(invoke("agenda:createBlock", blockInput()), /is down/);
    assert.equal(state.macCalls.creates.length, 0, "an unknown Google result is never ignored");
  });
});

test("agenda and range handlers reject malformed input before any synthetic write", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    await assert.rejects(
      invoke("calendar:listRange", { startDate: "2026-02-30", days: 1 }),
      /real date/,
    );
    await assert.rejects(
      invoke("calendar:listRange", { startDate: "2026-03-08", days: 43 }),
      /1 through 42/,
    );
    await assert.rejects(invoke("agenda:createBlock", blockInput({ endTime: "09:00" })), /after/);
    await assert.rejects(
      invoke(
        "agenda:createBlock",
        blockInput({
          task: { key: "task:list-1:task-1", source: "tasks", listId: "list-1", taskId: "wrong" },
        }),
      ),
      /does not match/,
    );
    assert.equal(state.calls.creates, 0);
    assert.equal(state.remoteEvents.size, 0);
  });
});

test("account replacement holds write and scope admission through status read and broadcast", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const previousScope = await invoke("agenda:getScope");
    const entered = Promise.withResolvers();
    const released = Promise.withResolvers();
    state.onConnect = () => {
      state.email = "new-account@example.test";
      state.beforeRemindersAccess = async () => {
        entered.resolve();
        await released.promise;
      };
    };
    const changing = invoke("google:connect");
    await entered.promise;
    await assert.rejects(invoke("agenda:getScope"), /identity is still loading/);
    await assert.rejects(
      invoke("tasks:create", { title: "Old account capture" }),
      /account connection/,
    );
    assert.equal(
      state.broadcasts.filter(({ channel }) => channel === "accounts:changed").length,
      0,
    );
    released.resolve();
    const status = await changing;
    assert.equal(status.google.email, "new-account@example.test");
    assert.equal(
      state.broadcasts.filter(({ channel }) => channel === "accounts:changed").length,
      1,
    );
    assert.notEqual(await invoke("agenda:getScope"), previousScope);
  });
});

test("a new reminder keeps whether its text may hold Google data", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    await invoke("reminders:create", { title: "From an answer", googleData: true });
    await invoke("reminders:create", { title: "Typed" });
    assert.deepEqual(
      state.createdReminders.map(({ title, googleData }) => [title, googleData]),
      [
        ["From an answer", true],
        ["Typed", false],
      ],
    );
  });
});

test("saves keep working while Google sign-in waits for the browser", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const previousScope = await invoke("agenda:getScope");
    const waiting = Promise.withResolvers();
    const approved = Promise.withResolvers();
    // The browser tab is open; it can sit there for the full ten-minute timeout.
    state.onAuthorize = async () => {
      waiting.resolve();
      await approved.promise;
    };
    state.onConnect = () => {
      state.email = "new-account@example.test";
    };
    const connecting = invoke("google:connect");
    await waiting.promise;
    assert.equal(await invoke("agenda:getScope"), previousScope);
    await invoke("tasks:create", { title: "Saved while the browser is open" });
    assert.equal(
      state.broadcasts.filter(({ channel }) => channel === "accounts:changed").length,
      0,
    );
    approved.resolve();
    const status = await connecting;
    assert.equal(status.google.email, "new-account@example.test");
    assert.notEqual(await invoke("agenda:getScope"), previousScope);
  });
});

test("an abandoned Google sign-in leaves the current account untouched", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const previousScope = await invoke("agenda:getScope");
    state.onAuthorize = async () => {
      throw new Error("Google sign-in timed out. Try again.");
    };
    await assert.rejects(invoke("google:connect"), /timed out/);
    assert.equal(await invoke("agenda:getScope"), previousScope);
    assert.equal(
      state.broadcasts.filter(({ channel }) => channel === "accounts:changed").length,
      0,
    );
  });
});

test("a failed account change invalidates stale state without inventing account status", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const previousScope = await invoke("agenda:getScope");
    state.onConnect = async () => {
      throw new Error("Connection cancelled");
    };
    await assert.rejects(invoke("google:connect"), /Connection cancelled/);
    assert.equal(await invoke("agenda:getScope"), previousScope);
    assert.deepEqual(
      state.broadcasts.filter(({ channel }) => channel === "accounts:changed"),
      [{ channel: "accounts:changed", payload: undefined }],
    );
    assert.equal(state.accountInvalidations, 1);
  });
});

test("a failed status read after account replacement still clears old state before admission resumes", async () => {
  await withFixture(async (state) => {
    const invoke = await loadHarness(state);
    const previousScope = await invoke("agenda:getScope");
    state.onConnect = () => {
      state.email = "new-account@example.test";
      state.beforeRemindersAccess = async () => {
        throw new Error("Status unavailable");
      };
    };
    await assert.rejects(invoke("google:connect"), /Status unavailable/);
    assert.deepEqual(
      state.broadcasts.filter(({ channel }) => channel === "accounts:changed"),
      [{ channel: "accounts:changed", payload: undefined }],
    );
    assert.equal(state.accountInvalidations, 1);
    assert.notEqual(await invoke("agenda:getScope"), previousScope);
    await invoke("tasks:create", { title: "New account capture" });
  });
});

test("the weekly review leaves out lists turned off in Settings", async () => {
  await withFixture(async (state) => {
    state.settings.lists = { tasks: { "side-list": false }, reminders: { groceries: false } };
    const task = (id, listId, title) => ({
      id,
      listId,
      listTitle: listId,
      title,
      notes: null,
      due: null,
      completed: true,
      completedAt: new Date().toISOString(),
    });
    const reminder = (ref, listId, title) => ({
      identity: ref,
      ref,
      listId,
      listTitle: listId,
      title,
    });
    state.completedTasks = [
      task("t-1", "work", "Booked the venue"),
      task("t-2", "side-list", "Bought a domain"),
    ];
    state.completedReminders = [
      reminder("r-1", "home", "Paid the rent"),
      reminder("r-2", "groceries", "Bought eggs"),
      reminder("r-3", undefined, "Reminder without a list"),
    ];
    const invoke = await loadHarness(state);
    const review = await invoke("review:data");
    assert.equal(review.tasks.state, "ok");
    assert.deepEqual(
      review.tasks.items.map((item) => item.title),
      ["Booked the venue"],
    );
    assert.equal(review.reminders.state, "ok");
    assert.deepEqual(
      review.reminders.items.map((item) => item.title),
      ["Paid the rent", "Reminder without a list"],
    );
    assert.equal(review.reminders.coverage.loaded, 2);

    state.settings.lists = { tasks: {}, reminders: {} };
    const everything = await invoke("review:data");
    assert.equal(everything.tasks.items.length, 2);
    assert.equal(everything.reminders.items.length, 3);
  });
});
