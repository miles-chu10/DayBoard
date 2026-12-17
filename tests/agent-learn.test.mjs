import assert from "node:assert/strict";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const handlers = new Map();
const added = [];
globalThis.__agentLearn = { handlers, added, reply: "", account: new AbortController() };

const stubs = {
  name: "agent-stubs",
  setup(build) {
    const map = {
      "../platform/index.js": `export const ipcMain = {
        handle: (channel, fn) => globalThis.__agentLearn.handlers.set(channel, fn),
        handleWithSession: (channel, capture, fn) => globalThis.__agentLearn.handlers.set(channel, (...args) => fn(capture(new AbortController().signal), ...args)),
        broadcast() {},
      };`,
      "../services/agent-stores.js": `const noop = async () => [];
      export const addMemoryEntry = async (text, source) => {
        globalThis.__agentLearn.added.push([text, source]);
        return [];
      };
      export const deleteMemoryEntry = noop, deleteNote = noop, getNote = noop, listActivity = noop,
        listMemories = noop, listNotes = noop, listUsage = noop, putNote = noop, recordUsage = () => {};`,
      "../services/ai/chatgpt-auth.js": `export const captureChatGPTSession = signal => AbortSignal.any([signal, globalThis.__agentLearn.account.signal]);`,
      "../services/ai/completion.js": `export const runCompletion = async ({chatgptSignal}) => {
        chatgptSignal?.throwIfAborted();
        return {text: globalThis.__agentLearn.reply};
      };`,
      "../services/ai/usage-events.js": "export const onRequestUsage = () => () => {};",
      "../services/demo-data.js": `export const isDemoMode = () => false;
      export const demoCompletion = () => "NONE";`,
      "../services/settings-store.js": `export const getSettings = async () => { await globalThis.__agentLearn.settingsGate; return { ai: { enabled: true, memory: true } }; };`,
    };
    build.onResolve({ filter: /.*/ }, (args) =>
      map[args.path] ? { path: args.path, namespace: "agent-stub" } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "agent-stub" }, (args) => ({
      contents: map[args.path],
      loader: "js",
    }));
  },
};

const agent = await loadTs("main/handlers/agent.ts", [stubs]);
agent.registerAgentHandlers();
const invoke = (channel, payload) => handlers.get(channel)({}, payload);

test("memory:learn suggests a preference but saves nothing until the user confirms", async () => {
  globalThis.__agentLearn.reply = "Skip the greeting.";
  const result = await invoke("memory:learn", {
    draft: "Hi Sam, thanks so much for reaching out about lunch! Today works great.",
    sent: "Today works.",
  });
  assert.deepEqual(result, { learned: "Skip the greeting." });
  assert.deepEqual(added, []);

  await invoke("memory:add", { text: "Skip the greeting.", source: "learned" });
  assert.deepEqual(added, [["Skip the greeting.", "learned"]]);
});

test("memory:add records the user as the source unless it confirms a learned one", async () => {
  added.length = 0;
  await invoke("memory:add", { text: "Call me Alex" });
  await invoke("memory:add", { text: "Be terse", source: "agent" });
  assert.deepEqual(added, [
    ["Call me Alex", "you"],
    ["Be terse", "you"],
  ]);
});

test("memory learning binds the submission before reading AI settings", async () => {
  const gate = Promise.withResolvers();
  globalThis.__agentLearn.settingsGate = gate.promise;
  const pending = invoke("memory:learn", {
    draft: "Hi Sam, thanks so much for reaching out about lunch! Today works great.",
    sent: "Today works.",
  });
  globalThis.__agentLearn.account.abort(new Error("account changed"));
  globalThis.__agentLearn.account = new AbortController();
  gate.resolve();
  await assert.rejects(pending, /account changed/);
});
