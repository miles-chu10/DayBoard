import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { Buffer } from "node:buffer";
import { build } from "esbuild";

let sequence = 0;
async function fixture(demo = false, preview = true) {
  const handlers = new Map();
  const calls = [];
  const state = { status: "disconnected", sharing: false, profiles: [] };
  globalThis.__chatgptHandlers = {
    demo,
    calls,
    state,
    result: { text: "OK", usage: {} },
    ipc: {
      handle: (channel, fn) => handlers.set(channel, fn),
      broadcast: (...args) => calls.push(["broadcast", ...args]),
    },
  };
  const auth = `export const captureChatGPTSession=signal=>signal; const f=globalThis.__chatgptHandlers;
    export const subscribeChatGPT=listener=>{f.listener=listener;return()=>{}};
    export const getChatGPTState=async()=>{f.calls.push(['state']);return f.state};
    export const startChatGPTSignIn=async input=>{f.calls.push(['signIn',input]);return f.state};
    export const cancelChatGPTSignIn=async()=>{f.calls.push(['cancel']);return f.state};
    export const selectChatGPTProfile=async id=>{f.calls.push(['select',id]);return f.state};
    export const disconnectChatGPT=async()=>{f.calls.push(['disconnect']);return f.state};`;
  const stubs = {
    platform: `export const ipcMain=globalThis.__chatgptHandlers.ipc; export const shell={openExternal:async url=>{globalThis.__chatgptHandlers.calls.push(['open',url])}};`,
    "demo-data.js": `export const isDemoMode=()=>globalThis.__chatgptHandlers.demo; export const assertNotDemo=channel=>{if(isDemoMode())throw Error(channel+': demo mode')};`,
    "settings-store.js": `export const getSettings=async()=>({ai:{chatgptModel:'chosen-model'}});`,
    "chatgpt-auth.js": auth,
    "chatgpt-provider.js": `const f=globalThis.__chatgptHandlers;
      export const listChatGPTModels=async()=>{f.calls.push(['models']);return[{id:'fixture-model',name:'Fixture'}]};
      export const runChatGPTCompletion=async input=>{f.calls.push(['run',input]);return f.result};`,
  };
  const result = await build({
    entryPoints: [
      fileURLToPath(new globalThis.URL("../main/handlers/chatgpt.ts", import.meta.url)),
    ],
    define: { __DAYBOARD_CHATGPT_PREVIEW__: JSON.stringify(preview) },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "chatgpt-offline-handlers",
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            const key = /(?:platform\/index\.js|@glaze\/core\/backend)$/.test(args.path)
              ? "platform"
              : args.path.split("/").at(-1);
            return stubs[key] ? { path: key, namespace: "fixture" } : undefined;
          });
          api.onLoad({ filter: /.*/, namespace: "fixture" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const module = await import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text + `\n//${sequence++}`).toString("base64")}`
  );
  module.registerChatGPTHandlers();
  return { handlers, calls, state, internal: globalThis.__chatgptHandlers };
}

test("ChatGPT status and notifications do not expose authentication material", async () => {
  const { handlers, calls, state, internal } = await fixture();
  assert.deepEqual(await handlers.get("chatgpt:state")(), state);
  internal.listener();
  assert.deepEqual(calls, [["state"], ["broadcast", "chatgpt:changed", {}]]);
});

test("ChatGPT sign-in validates account choices before touching authentication", async () => {
  const { handlers, calls } = await fixture();
  const signIn = handlers.get("chatgpt:signIn");
  for (const value of [
    undefined,
    null,
    [],
    "x",
    { newAccount: "true" },
    { profileId: "" },
    { profileId: 3 },
    { profileId: "x".repeat(161) },
    { newAccount: true, profileId: "saved" },
  ]) {
    assert.throws(() => signIn({}, value));
  }
  assert.deepEqual(calls, []);
  await signIn({}, {});
  await signIn({}, { profileId: "saved" });
  await signIn({}, { newAccount: true });
  assert.deepEqual(calls, [
    ["signIn", {}],
    ["signIn", { profileId: "saved" }],
    ["signIn", { newAccount: true }],
  ]);
});

test("ChatGPT account selection is validated and forwarded", async () => {
  const { handlers, calls } = await fixture();
  const select = handlers.get("chatgpt:selectProfile");
  assert.throws(() => select({}, {}));
  assert.throws(() => select({}, []));
  await select({}, { id: "saved" });
  await handlers.get("chatgpt:cancelSignIn")();
  await handlers.get("chatgpt:disconnect")();
  assert.deepEqual(calls, [["select", "saved"], ["cancel"], ["disconnect"]]);
});

test("demo ChatGPT channels reject mutations and never call authentication or inference", async () => {
  const { handlers, calls } = await fixture(true);
  assert.deepEqual(await handlers.get("chatgpt:state")(), {
    status: "disconnected",
    sharing: false,
    profiles: [],
    error: "ChatGPT sign-in is unavailable in demo mode.",
  });
  assert.deepEqual(await handlers.get("chatgpt:models")(), []);
  for (const channel of [
    "chatgpt:signIn",
    "chatgpt:cancelSignIn",
    "chatgpt:selectProfile",
    "chatgpt:disconnect",
    "chatgpt:manageUsage",
    "chatgpt:test",
  ]) {
    await assert.rejects(
      async () => handlers.get(channel)({}, { newAccount: true, id: "saved" }),
      /demo mode/,
    );
  }
  assert.deepEqual(calls, []);
});

test("ChatGPT manages usage at a fixed trusted destination", async () => {
  const { handlers, calls } = await fixture();
  await handlers.get("chatgpt:manageUsage")({}, { url: "https://malicious.test" });
  assert.deepEqual(calls, [["open", "https://chatgpt.com/settings/usage"]]);
});

test("ChatGPT connection test uses the saved model and bounded tool-free request", async () => {
  const { handlers, calls } = await fixture();
  assert.deepEqual(await handlers.get("chatgpt:test")(), { ok: true });
  assert.equal(calls.length, 1);
  const [operation, input] = calls[0];
  assert.equal(operation, "run");
  assert.equal(input.model, "chosen-model");
  assert.deepEqual(input.mcpServers, []);
  assert.deepEqual(input.messages, [{ role: "user", content: "Test connection." }]);
  assert.equal(input.signal.aborted, false);
  assert.ok(input.signal instanceof globalThis.AbortSignal);
});

test("ChatGPT connection test cannot report an empty response as success", async () => {
  const { handlers, internal } = await fixture();
  internal.result = { text: "  ", usage: {} };
  await assert.rejects(() => handlers.get("chatgpt:test")(), /without a text response/);
});

test("disabled builds reject direct ChatGPT IPC without reaching providers, credentials or external URLs", async () => {
  const { handlers, calls } = await fixture(false, false);
  assert.equal((await handlers.get("chatgpt:state")()).sharing, false);
  assert.deepEqual(await handlers.get("chatgpt:models")(), []);
  for (const channel of [
    "signIn",
    "cancelSignIn",
    "selectProfile",
    "disconnect",
    "manageUsage",
    "test",
  ]) {
    await assert.rejects(
      async () => handlers.get("chatgpt:" + channel)({}, { id: "fixture" }),
      /unavailable/,
    );
  }
  assert.deepEqual(calls, []);
});
