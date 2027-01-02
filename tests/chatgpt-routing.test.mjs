import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { fileURLToPath } from "node:url";
import test from "node:test";
import { build } from "esbuild";

const root = fileURLToPath(new globalThis.URL("../", import.meta.url));
let sequence = 0;

async function fixture({ allowInference = false } = {}) {
  let releaseAttachments;
  let reachedAttachments;
  const waiting = new Promise((resolve) => {
    reachedAttachments = resolve;
  });
  const held = new Promise((resolve) => {
    releaseAttachments = resolve;
  });
  const profile = (id) => ({
    id,
    clientId: `oaiapp_${id}`,
    label: id,
    subject: id,
    tokens: {
      access: `synthetic-${id}`,
      refresh: `synthetic-refresh-${id}`,
      idToken: "synthetic-id",
      scopes: ["resource.invoke", "chatgpt.tokens.use.direct"],
      expiresAt: Date.now() + 3_600_000,
      nonce: "synthetic-nonce",
      session: id,
      verified: true,
    },
  });
  const handlers = new Map();
  const streams = new Map();
  const requests = [];
  globalThis.__chatgptRouting = {
    store: {
      version: 1,
      hostId: "urn:uuid:00000000-0000-4000-8000-000000000000",
      activeProfileId: "A",
      profiles: [profile("A"), profile("B")],
    },
    settings: {
      ai: {
        enabled: true,
        providerChosen: true,
        provider: "chatgpt",
        assistantProvider: "",
        chatgptModel: "shared-model",
        useMcpInAssistant: false,
      },
    },
    attachment: async () => {
      reachedAttachments();
      await held;
      return "\nSynthetic account-A attachment";
    },
    requests,
    cliRun: () => {
      throw new Error("CLI forbidden");
    },
    ipc: {
      handle: (channel, fn) => handlers.set(channel, fn),
      handleStream: (channel, fn, capture) =>
        streams.set(channel, async (payload, send, context) => {
          const providerSignal = capture?.(context.signal);
          await globalThis.__chatgptRouting.admission?.();
          return fn(payload, send, { ...context, providerSignal });
        }),
      broadcast() {},
    },
  };
  const previousFetch = globalThis.fetch;
  globalThis.fetch = async (url, options) => {
    requests.push({ url: String(url), bearer: options.headers.Authorization });
    if (String(url).endsWith("/models"))
      return new globalThis.Response(
        JSON.stringify({
          models: [{ slug: "shared-model", display_name: "Shared", visibility: "list" }],
        }),
      );
    if (!allowInference) throw new Error("Inference must never run after the account changes");
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(JSON.parse(options.body).model, "shared-model");
    return new globalThis.Response(
      'data: {"type":"response.completed","response":{"status":"completed","output":[{"type":"message","content":[{"type":"output_text","text":"OK"}]}]}}\n\n',
      { headers: { "content-type": "text/event-stream" } },
    );
  };
  const stubs = {
    backend: `export const app={getPath:()=>'/nonexistent-chatgpt-fixture'};export const ipcMain=globalThis.__chatgptRouting.ipc;export const shell={openExternal:async()=>{throw Error('Browser must not open')}};export const safeStorage={decryptString:async b=>b.toString(),encryptString:async s=>Buffer.from(s)};export const logger={error(){},warn(){}};export const clipboard={};`,
    "file-store.js": `export const readFileIfExists=async()=>Buffer.from(JSON.stringify(globalThis.__chatgptRouting.store));export const writeFileAtomic=async(_,data)=>{globalThis.__chatgptRouting.store=JSON.parse(data.toString())};export const writeFileAtomicSync=(_,data)=>{globalThis.__chatgptRouting.store=JSON.parse(data.toString())};export function createSerialQueue(){let tail=Promise.resolve();const run=fn=>{const next=tail.then(fn,fn);tail=next.catch(()=>{});return next};run.drain=()=>tail;return run}export const readJsonFile=async()=>null;`,
    "demo-data.js": `export const isDemoMode=()=>false;export const assertNotDemo=()=>{};export const demoAssistantReply=()=>'';export const demoCompletion=()=>'';export const demoActivity=()=>[];export const demoMemories=()=>[];export const demoNotes=()=>[];export const demoUsage=()=>[];`,
    "settings-store.js": `export const getSettings=async()=>globalThis.__chatgptRouting.settings;export const getMcpServers=async()=>[];export const deleteMcpServer=async()=>{};export const saveMcpServer=async()=>{};export const normalizeMcpServer=x=>x;export const saveSettings=async()=>{};export const settingsAffectData=()=>false;`,
    "attachments.js": `export const attachmentContext=()=>globalThis.__chatgptRouting.attachment();export const pickAttachments=async()=>[];`,
    "api-keys.js": `export const API_PROVIDERS=[];export const isApiProvider=()=>false;export const getApiKeyStatuses=async()=>({});export const clearApiKey=async()=>{};export const saveApiKey=async()=>{};`,
    "api-providers.js": `export const API_LABEL={};export const apiLanguageModel=()=>{throw Error('Fallback forbidden')};export const resolveApiModel=apiLanguageModel;export const listApiModels=apiLanguageModel;`,
    "cli-providers.js": `export const runCliCompletion=input=>globalThis.__chatgptRouting.cliRun(input);export const checkCliProvider=async()=>({});export const isCancelled=()=>false;export const listGeminiModels=()=>[];export const resolveCli=async()=>null;export const cancelCliSignIn=()=>{};export const startCliSignIn=async()=>({});export const codexAvailable=async()=>false;`,
    "codex-models.js": `export const clearCodexModels=()=>{};export const listCodexModels=async()=>[];`,
    "provider-resolution.js": `export const resolveConfiguredProvider=async p=>p;`,
    "assistant-mcp.js": `export const resolveAssistantMcpServers=()=>[];`,
    "mcp-client.js": `export const openMcpSession=()=>{throw Error('MCP forbidden')};export const testMcpServer=async()=>({});`,
    "dictation.js": `export const transcribe=()=>{throw Error('Dictation forbidden')};`,
    "mcp-http-server.js": `export const checkAssistantMcpConnection=async()=>({});export const getAssistantMcpStatus=()=>({});export const getExternalMcpUrl=()=>null;export const getActiveAssistantMcpServerConfig=()=>null;export const getExternalMcpStartError=()=>null;export const createAssistantMcpTransport=()=>{throw Error('MCP forbidden')};`,
    "mcp-access-key.js": `export const getMcpAccessKey=async()=>'';export const regenerateMcpAccessKey=async()=>'';`,
    ai: `export const streamText=()=>{throw Error('API fallback forbidden')};export const stepCountIs=()=>{};export const tool=x=>x;export class GlazeAIError extends Error{};export const glaze=streamText;`,
  };
  const result = await build({
    stdin: {
      contents: `export {runAssistant} from './main/services/ai/assistant.ts';export {selectChatGPTProfile,disposeChatGPT,captureChatGPTSession} from './main/services/ai/chatgpt-auth.ts';export {registerAIHandlers} from './main/handlers/ai.ts';export {registerChatGPTHandlers} from './main/handlers/chatgpt.ts';`,
      resolveDir: root,
    },
    define: { __DAYBOARD_CHATGPT_PREVIEW__: "true" },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "chatgpt-routing-fixtures",
        setup(api) {
          api.onResolve({ filter: /.*/ }, (args) => {
            const key = /(?:platform\/index\.js|@glaze\/core\/backend)$/.test(args.path)
              ? "backend"
              : args.path === "@glaze/core/ai"
                ? "ai"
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
  module.registerAIHandlers();
  module.registerChatGPTHandlers();
  return {
    module,
    requests,
    waiting,
    releaseAttachments,
    handlers,
    streams,
    internal: globalThis.__chatgptRouting,
    close() {
      module.disposeChatGPT();
      globalThis.fetch = previousFetch;
    },
  };
}

test("an Assistant account switch during attachment preparation cancels before inference on another account", async () => {
  const f = await fixture();
  try {
    const pending = f.module.runAssistant(
      {
        messages: [{ role: "user", content: "Synthetic A prompt" }],
        system: "Synthetic policy",
        attachments: ["synthetic-file"],
      },
      () => {},
      new globalThis.AbortController().signal,
    );
    await f.waiting;
    await f.module.selectChatGPTProfile("B");
    f.releaseAttachments();
    await assert.rejects(pending, /cancelled|changed/);
    assert.deepEqual(f.requests, [
      { url: "https://api.openai.com/v1/models", bearer: "Bearer synthetic-A" },
    ]);
  } finally {
    f.close();
  }
});

for (const route of ["ai:run", "ai:assistant", "chatgpt:test"]) {
  test(`${route} fetches one catalog before inference`, async () => {
    const f = await fixture({ allowInference: true });
    try {
      if (route.startsWith("ai:")) {
        const result = await f.streams.get(route)(
          {
            system: "Synthetic policy",
            prompt: "Synthetic prompt",
            messages: [{ role: "user", content: "Synthetic prompt" }],
          },
          () => {},
          { signal: new globalThis.AbortController().signal },
        );
        assert.equal(result.text, "OK");
      } else {
        assert.deepEqual(await f.handlers.get(route)(), { ok: true });
      }
      assert.deepEqual(f.requests, [
        { url: "https://api.openai.com/v1/models", bearer: "Bearer synthetic-A" },
        { url: "https://api.openai.com/v1/responses", bearer: "Bearer synthetic-A" },
      ]);
    } finally {
      f.close();
    }
  });

  test(`${route} pins the account before settings and model preparation`, async () => {
    const f = await fixture();
    try {
      let release;
      let entered;
      const reached = new Promise((resolve) => {
        entered = resolve;
      });
      const held = new Promise((resolve) => {
        release = resolve;
      });
      const settings = f.internal.settings;
      Object.defineProperty(f.internal, "settings", {
        get() {
          entered();
          return held.then(() => settings);
        },
      });
      const pending = route.startsWith("ai:")
        ? f.streams.get(route)(
            {
              system: "Synthetic policy",
              prompt: "Synthetic A prompt",
              messages: [{ role: "user", content: "Synthetic A prompt" }],
            },
            () => {},
            { signal: new globalThis.AbortController().signal },
          )
        : f.handlers.get(route)();
      await reached;
      await f.module.selectChatGPTProfile("B");
      release();
      await assert.rejects(pending, /cancelled|changed/);
      assert.deepEqual(f.requests, []);
    } finally {
      f.close();
    }
  });
}

for (const route of ["ai:run", "ai:assistant"]) {
  for (const provider of ["chatgpt", "gemini"]) {
    test(`${route} keeps ${provider} requests scoped during delayed stream admission`, async () => {
      const f = await fixture();
      try {
        f.internal.settings.ai.provider = provider;
        const held = Promise.withResolvers();
        f.internal.admission = () => held.promise;
        f.internal.cliRun = async ({ signal }) => {
          assert.equal(signal.aborted, false);
          return "Synthetic CLI answer";
        };
        const pending = f.streams.get(route)(
          {
            system: "Synthetic policy",
            prompt: "Synthetic A prompt",
            messages: [{ role: "user", content: "Synthetic A prompt" }],
            attachments: provider === "chatgpt" ? ["synthetic-A"] : [],
          },
          () => {},
          { signal: new globalThis.AbortController().signal },
        );
        await f.module.selectChatGPTProfile("B");
        held.resolve();
        if (provider === "chatgpt") {
          f.releaseAttachments();
          await assert.rejects(pending, /cancelled|changed/);
        } else {
          assert.equal((await pending).text, "Synthetic CLI answer");
        }
        assert.deepEqual(f.requests, []);
      } finally {
        f.close();
      }
    });
  }
}

test("Assistant rejects a message prepared before an account change in another window", async () => {
  const f = await fixture({ allowInference: true });
  try {
    const previous = await f.handlers.get("chatgpt:state")();
    await f.module.selectChatGPTProfile("B");
    f.releaseAttachments();
    await assert.rejects(
      f.streams.get("ai:assistant")(
        {
          expectedProvider: "chatgpt",
          expectedChatGPTSession: previous.sessionRevision,
          messages: [{ role: "user", content: "Synthetic A prompt" }],
          system: "Synthetic policy",
          attachments: ["synthetic-A"],
        },
        () => {},
        { signal: new globalThis.AbortController().signal },
      ),
      /account changed/i,
    );
    assert.deepEqual(f.requests, []);
    assert.notEqual(
      (await f.handlers.get("chatgpt:state")()).sessionRevision,
      previous.sessionRevision,
    );
  } finally {
    f.close();
  }
});
