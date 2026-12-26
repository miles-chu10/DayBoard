import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

// Quick Capture must parse through the same runner as `ai:run`, so provider options added there
// (effort, the explicit Codex default) also reach Quick Capture. Everything but the wiring is
// stubbed; prompt-cache.test.mjs covers what runCompletion sends.
const fixture = {
  completions: [],
  handlers: new Map(),
  account: new AbortController(),
  deps: null,
  accountListeners: [],
  cleared: 0,
  closed: 0,
  licenseChecks: 0,
};
globalThis.__quickCaptureWiring = fixture;

const STUBS = {
  electron: `export class Notification { static isSupported() { return true; } on() { return this; } show() {} close() { globalThis.__quickCaptureWiring.closed += 1; } }`,
  "productivity.js": `export const createCalendarEvent = async () => ({}); export const getAccountsStatus = async () => ({}); export const requireAgendaScope = async () => "scope"; export const onAccountsChanged = (listener) => globalThis.__quickCaptureWiring.accountListeners.push(listener);`,
  "platform/index.js": `export const ipcMain = { handle() {}, handleWithSession(channel, capture, fn) { const f=globalThis.__quickCaptureWiring; f.handlers.set(channel, (...args)=>fn(capture(new AbortController().signal), ...args)); }, broadcast() {} }; export const logger = { error() {}, warn() {} };`,
  "ipc.js": `export const runGuardedCommand = (_channel, run) => run();
    export const assertAiAccess = async () => { globalThis.__quickCaptureWiring.licenseChecks += 1; };`,
  "chatgpt-auth.js": `export const captureChatGPTSession = signal => AbortSignal.any([signal, globalThis.__quickCaptureWiring.account.signal]);`,
  "completion.js": `export const runCompletion = async (input) => {
    input.chatgptSignal.throwIfAborted();
    globalThis.__quickCaptureWiring.completions.push(input);
    return { text: "parsed", usage: undefined };
  };`,
  "apple-reminders.js": `export const createReminder = async () => ({}); export const deleteReminder = async () => {};`,
  "apple-calendar.js": `export const isAppleCalendarId = (id) => id.startsWith("apple:"); export const deleteAppleEvent = async () => {};`,
  "capture-service.js": `export const createCaptureService = (deps) => {
    globalThis.__quickCaptureWiring.deps = deps;
    return { submit: async (input, session) => deps.complete("capture system", input.text, session), undo: async () => {}, recent: () => [], clear: () => { globalThis.__quickCaptureWiring.cleared += 1; } };
  };`,
  "demo-data.js": `export const isDemoMode = () => false;`,
  "google-api.js": `export const createTask = async () => ({}); export const deleteEvent = async () => {}; export const deleteTask = async () => {};`,
  "pending-writes.js": `export const trackPendingWrite = (run) => run();`,
  "settings-store.js": `export const getSettings = async () => globalThis.__captureSettings ?? { ai: { replyLanguage: "" } };`,
  "notification-status.js": `export const recordNotificationResult = () => {};`,
  "panel-window.js": `export const isPanelVisible = () => false; export const showPanel = async () => {};`,
};

const stubPlugin = {
  name: "quick-capture-wiring",
  setup(api) {
    api.onResolve({ filter: /.*/ }, (args) => {
      const key = Object.keys(STUBS).find(
        (name) => args.path === name || args.path.endsWith(`/${name}`),
      );
      return key ? { path: key, namespace: "stub" } : undefined;
    });
    api.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
      contents: STUBS[args.path],
      loader: "js",
    }));
  },
};

const handlers = await loadTs("main/system-panels/capture-handlers.ts", [stubPlugin]);

test("Quick Capture's AI parse runs through runCompletion, like ai:run", async () => {
  assert.ok(fixture.deps, "the capture service was created");
  assert.equal(
    await fixture.deps.complete(
      "capture system",
      "Call dentist Thursday 3pm",
      fixture.account.signal,
    ),
    "parsed",
  );
  assert.equal(fixture.completions.length, 1);
  const [call] = fixture.completions;
  assert.equal(call.system, "capture system");
  assert.equal(call.prompt, "Call dentist Thursday 3pm");
  assert.ok(call.signal instanceof AbortSignal);
});

test("Quick Capture's AI parse follows the reply language setting", async () => {
  globalThis.__captureSettings = { ai: { replyLanguage: "nl" } };
  try {
    await fixture.deps.complete(
      "capture system",
      "Bel tandarts donderdag 15:00",
      fixture.account.signal,
    );
    const call = fixture.completions.at(-1);
    assert.ok(call.system.startsWith("capture system"));
    assert.match(call.system, /Dutch \(Nederlands\)/);
  } finally {
    delete globalThis.__captureSettings;
  }
});

test("Quick Capture's AI parse asks the license guard every AI channel uses", async () => {
  assert.ok(fixture.deps, "the capture service was created");
  await fixture.deps.assertAiAccess();
  assert.equal(fixture.licenseChecks, 1);
});

test("an account change clears recent captures, so the previous account's items never show", () => {
  handlers.registerCaptureHandlers();
  assert.equal(fixture.accountListeners.length, 1);
  fixture.deps.onCreated({
    id: "old-account",
    draft: { kind: "task", title: "Private task", notes: "", date: "", time: "", endTime: "" },
  });
  fixture.accountListeners[0]();
  assert.equal(fixture.cleared, 1);
  assert.equal(fixture.closed, 1, "previous-account confirmation is closed");
});

test("capture IPC pins the account before the reply-language lookup", async () => {
  handlers.registerCaptureHandlers();
  const gate = Promise.withResolvers();
  globalThis.__captureSettings = gate.promise;
  try {
    const before = fixture.completions.length;
    const pending = fixture.handlers.get("capture:submit")({}, { text: "Synthetic A text" });
    fixture.account.abort(new Error("account changed"));
    fixture.account = new AbortController();
    gate.resolve({ ai: { replyLanguage: "" } });
    await assert.rejects(pending, /account changed/);
    assert.equal(fixture.completions.length, before);
  } finally {
    delete globalThis.__captureSettings;
  }
});
