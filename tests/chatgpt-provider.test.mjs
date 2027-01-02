import assert from "node:assert/strict";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import test, { after, afterEach, beforeEach } from "node:test";
import { build } from "esbuild";

const root = fileURLToPath(new globalThis.URL("../", import.meta.url));
const temporary = await mkdtemp(path.join(tmpdir(), "dayboard-chatgpt-provider-"));
const output = path.join(temporary, "provider.mjs");
await build({
  entryPoints: [path.join(root, "main/services/ai/chatgpt-provider.ts")],
  outfile: output,
  bundle: true,
  platform: "node",
  format: "esm",
  plugins: [
    {
      name: "offline-chatgpt",
      setup(api) {
        api.onResolve({ filter: /\/(chatgpt-auth|mcp-client)\.js$/ }, ({ path: name }) => ({
          path: name,
          namespace: "fixture",
        }));
        api.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: name }) => ({
          contents: name.endsWith("chatgpt-auth.js")
            ? `
          export const withChatGPTAccess = async (operation, signal) => {
            const f = globalThis.__chatgptProvider;
            f.access++;
            f.active = true;
            try { return await operation(f.token, globalThis.AbortSignal.any([signal, f.account.signal])); }
            finally { f.active = false; }
          };
        `
            : `
          export const openMcpSession = async () => {
            const f = globalThis.__chatgptProvider;
            f.opened++;
            if (f.opening) await f.opening;
            return { tools: f.tools, errors: f.mcpErrors, close: async () => { f.closed++; } };
          };
        `,
          loader: "js",
        }));
      },
    },
  ],
});
const { listChatGPTModels, resolveChatGPTModel, runChatGPTCompletion } = await import(
  pathToFileURL(output)
);
after(() => rm(temporary, { recursive: true, force: true }));

const realFetch = globalThis.fetch;
const model = { id: "test-model", name: "Test model", contextWindow: 200_000 };
const catalog = [
  { slug: model.id, display_name: model.name, context_window: 200_000, visibility: "list" },
];
let fixture;
beforeEach(() => {
  fixture = globalThis.__chatgptProvider = {
    token: "synthetic-oauth-token",
    account: new globalThis.AbortController(),
    catalog,
    responses: [],
    requests: [],
    tools: [],
    mcpErrors: [],
    access: 0,
    opened: 0,
    closed: 0,
  };
  globalThis.fetch = async (url, init) => {
    assert.equal(fixture.active, true, "network activity stays inside the auth operation");
    assert.equal(init.headers.Authorization, `Bearer ${fixture.token}`);
    assert.equal(init.redirect, "error");
    assert.equal(init.credentials, "omit");
    assert.ok(init.signal instanceof globalThis.AbortSignal);
    fixture.requests.push({ url, ...init, body: init.body ? JSON.parse(init.body) : undefined });
    if (fixture.fetch) return fixture.fetch(url, init);
    if (url === "https://api.openai.com/v1/models")
      return globalThis.Response.json({ models: fixture.catalog });
    assert.equal(url, "https://api.openai.com/v1/responses");
    assert.equal(init.method, "POST");
    const response = fixture.responses.shift();
    assert.ok(response, "unexpected extra request/retry");
    return response;
  };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  delete globalThis.__chatgptProvider;
});

const delta = (text) => ({ type: "response.output_text.delta", delta: text });
const message = (text) => ({
  type: "message",
  id: "msg-1",
  role: "assistant",
  status: "completed",
  content: [{ type: "output_text", text, annotations: [] }],
});
const completed = (output = [message("Done")], extra = {}) => ({
  type: "response.completed",
  response: {
    status: "completed",
    model: "resolved-test-model",
    output,
    usage: { input_tokens: 12, output_tokens: 3, input_tokens_details: { cached_tokens: 4 } },
    ...extra,
  },
});
function stream(events, { fragments = false, trailing = false, separator = "\n" } = {}) {
  const text =
    events
      .map((event) =>
        typeof event === "string"
          ? event
          : `event: ${event.type}${separator}data: ${JSON.stringify(event)}`,
      )
      .join(separator + separator) + (trailing ? "" : separator + separator);
  const bytes = new globalThis.TextEncoder().encode(text);
  return new globalThis.Response(
    new globalThis.ReadableStream({
      start(controller) {
        if (fragments) for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        else controller.enqueue(bytes);
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}
function options(overrides = {}) {
  return {
    model,
    system: "Synthetic instructions",
    messages: [{ role: "user", content: "Synthetic question" }],
    mcpServers: [],
    signal: new globalThis.AbortController().signal,
    onDelta: () => {},
    ...overrides,
  };
}
function toolCall(id = "call-1", extra = {}) {
  return {
    type: "function_call",
    id: `item-${id}`,
    call_id: id,
    name: "Tasks_list",
    namespace: "dayboard_mcp",
    arguments: '{"list":"inbox"}',
    status: "completed",
    ...extra,
  };
}
function addTool(call = async () => "Synthetic tasks") {
  fixture.tools.push({
    server: "Tasks",
    tool: "list",
    qualifiedName: "Tasks_list",
    description: "List tasks",
    inputSchema: { type: "object", properties: { list: { type: "string" } } },
    call,
  });
}

test("account-specific catalog filters visibility, preserves ordering, and never caches across accounts", async () => {
  fixture.catalog = [
    { slug: "z", display_name: "First", visibility: "list", context_window: 123 },
    { slug: "hidden", display_name: "Hidden", visibility: "hidden" },
    { slug: "a", display_name: "Second", visibility: "list", context_window: -1 },
  ];
  assert.deepEqual(await listChatGPTModels(), [
    { id: "z", name: "First", contextWindow: 123 },
    { id: "a", name: "Second", contextWindow: null },
  ]);
  fixture.token = "synthetic-second-account";
  fixture.catalog = catalog;
  assert.deepEqual(await listChatGPTModels(), [model]);
  assert.equal(fixture.requests.length, 2);
});

test("model resolution rejects a stale selection and defaults only an empty selection", async () => {
  assert.deepEqual(await resolveChatGPTModel(""), model);
  await assert.rejects(resolveChatGPTModel("stale"), /unavailable for this account/);
  await assert.rejects(
    runChatGPTCompletion(options({ model: { ...model, id: "stale" } })),
    /unavailable for this account/,
  );
  assert.ok(fixture.requests.every((request) => request.method === "GET"));
});

test("a completion uses one catalog for model metadata and inference", async () => {
  fixture.responses.push(stream([completed()]));
  const result = await runChatGPTCompletion(
    options({
      model: "",
      prepare: async (validatedModel) => {
        assert.deepEqual(validatedModel, model);
        return { ...options(), system: `Model: ${validatedModel.name}` };
      },
    }),
  );
  assert.equal(result.text, "Done");
  assert.deepEqual(result.model, model);
  assert.deepEqual(
    fixture.requests.map(({ method }) => method),
    ["GET", "POST"],
  );
  assert.equal(fixture.requests.at(-1).body.model, model.id);
  assert.equal(fixture.requests.at(-1).body.instructions, `Model: ${model.name}`);
  assert.equal(fixture.access, 1);
});

test("an account switch during model-dependent setup cancels before inference", async () => {
  await assert.rejects(
    runChatGPTCompletion(
      options({
        model: model.id,
        prepare: async () => {
          fixture.account.abort();
          return options();
        },
      }),
    ),
    { name: "AbortError" },
  );
  assert.deepEqual(
    fixture.requests.map(({ method }) => method),
    ["GET"],
  );
  assert.equal(fixture.opened, 0);
  fixture.account = new globalThis.AbortController();
  fixture.token = "synthetic-second-account";
  fixture.catalog = [];
  await assert.rejects(
    runChatGPTCompletion(options({ model: model.id })),
    /unavailable for this account/,
  );
  assert.deepEqual(
    fixture.requests.map(({ method }) => method),
    ["GET", "GET"],
  );
});

test("request contract uses only the explicit ChatGPT bearer and supported Responses fields", async () => {
  fixture.responses.push(stream([delta("Hello"), completed([message("Hello")])]));
  const deltas = [];
  const result = await runChatGPTCompletion(options({ onDelta: (text) => deltas.push(text) }));
  const request = fixture.requests.at(-1);
  assert.deepEqual(request.body, {
    model: model.id,
    instructions: "Synthetic instructions",
    input: [{ role: "user", content: "Synthetic question" }],
    store: false,
    stream: true,
  });
  assert.equal(request.headers["Content-Type"], "application/json");
  assert.deepEqual(deltas, ["Hello"]);
  assert.equal(result.text, "Hello");
  assert.deepEqual(
    { ...result.usage, durationMs: 0 },
    {
      inputTokens: 12,
      outputTokens: 3,
      cacheReadTokens: 4,
      cacheWriteTokens: null,
      totalTokens: 15,
      route: "chatgpt",
      requestedModelId: "test-model",
      modelId: "resolved-test-model",
      durationMs: 0,
    },
  );
  assert.equal(fixture.access, 1);
  const source = await readFile(path.join(root, "main/services/ai/chatgpt-provider.ts"), "utf8");
  assert.doesNotMatch(
    source,
    /process\.env|backend-api|createOpenAI|from ["']openai|chat\/completions/,
  );
});

test("fragmented UTF-8, split CRLF, comments, and a terminal event without a newline are parsed", async () => {
  fixture.responses.push(
    stream([": heartbeat", delta("héllo 🌱"), completed([message("héllo 🌱")])], {
      fragments: true,
      separator: "\r\n",
      trailing: true,
    }),
  );
  const result = await runChatGPTCompletion(options());
  assert.equal(result.text, "héllo 🌱");
});

test("completed output supplies text when no text delta was sent", async () => {
  fixture.responses.push(stream([completed()]));
  const deltas = [];
  assert.equal(
    (await runChatGPTCompletion(options({ onDelta: (text) => deltas.push(text) }))).text,
    "Done",
  );
  assert.deepEqual(deltas, ["Done"]);
});

test("namespace tools execute in the account scope, replay all output, and aggregate completed rounds", async () => {
  const calls = [];
  addTool(async (args) => {
    assert.equal(fixture.active, true);
    calls.push(args);
    return "Synthetic tasks";
  });
  const reasoning = {
    type: "reasoning",
    id: "reason-1",
    summary: [],
    encrypted_content: "synthetic-encrypted-reasoning",
  };
  const commentary = { ...message("Checking."), phase: "commentary" };
  fixture.responses.push(
    stream([delta("Checking."), completed([reasoning, commentary, toolCall()])]),
    stream([delta("Done."), completed([message("Done.")])]),
  );
  const events = [];
  const result = await runChatGPTCompletion(
    options({ mcpServers: [{}], onTool: (event) => events.push(event) }),
  );
  const requests = fixture.requests.filter((request) => request.method === "POST");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].body.tools, [
    {
      type: "namespace",
      name: "dayboard_mcp",
      description: "Tools connected to the DayBoard assistant.",
      tools: [
        {
          type: "function",
          name: "Tasks_list",
          description: "List tasks",
          parameters: fixture.tools[0].inputSchema,
          strict: false,
        },
      ],
    },
  ]);
  assert.deepEqual(requests[1].body.input.slice(1), [
    reasoning,
    commentary,
    toolCall(),
    { type: "function_call_output", call_id: "call-1", output: "Synthetic tasks" },
  ]);
  assert.deepEqual(calls, [{ list: "inbox" }]);
  assert.deepEqual(events, [
    { id: "call-1", name: "list", status: "running" },
    { id: "call-1", name: "list", status: "success" },
  ]);
  assert.equal(result.text, "Checking.Done.");
  assert.equal(result.usage.inputTokens, 24);
  assert.equal(result.usage.outputTokens, 6);
  assert.equal(result.usage.cacheReadTokens, 8);
  assert.equal(result.usage.cacheWriteTokens, null);
  assert.equal(fixture.closed, 1);
  assert.equal(fixture.access, 1);
});

test("unknown, wrong-namespace, and malformed arguments never execute a tool", async () => {
  let calls = 0;
  addTool(async () => {
    calls++;
    return "unexpected";
  });
  for (const bad of [
    { name: "not_declared" },
    { namespace: "other" },
    { arguments: "not json" },
    { arguments: "[]" },
    { arguments: '{"nested":{"__proto__":{}}}' },
  ]) {
    fixture.responses.push(stream([completed([toolCall("bad", bad)])]));
    await assert.rejects(
      runChatGPTCompletion(options({ mcpServers: [{}] })),
      /unknown|invalid tool arguments/,
    );
  }
  assert.equal(calls, 0);
  assert.equal(fixture.closed, 5);
});

test("all calls are validated before any operation executes", async () => {
  let calls = 0;
  addTool(async () => {
    calls++;
    return "unexpected";
  });
  fixture.responses.push(
    stream([completed([toolCall(), toolCall("unknown", { name: "unlisted" })])]),
  );
  await assert.rejects(runChatGPTCompletion(options({ mcpServers: [{}] })), /unknown/);
  assert.equal(calls, 0);
});

test("replayed tool call ids fail without repeating a mutation", async () => {
  let calls = 0;
  addTool(async () => {
    calls++;
    return "once";
  });
  fixture.responses.push(stream([completed([toolCall()])]), stream([completed([toolCall()])]));
  await assert.rejects(runChatGPTCompletion(options({ mcpServers: [{}] })), /repeated tool call/);
  assert.equal(calls, 1);
  assert.equal(fixture.closed, 1);
});

test("tool errors report error state and send only safe failure text back to the model", async () => {
  addTool(async () => {
    throw new Error("synthetic-private-server-detail");
  });
  fixture.responses.push(stream([completed([toolCall()])]), stream([completed()]));
  const events = [];
  await runChatGPTCompletion(options({ mcpServers: [{}], onTool: (event) => events.push(event) }));
  assert.equal(events.at(-1).status, "error");
  assert.doesNotMatch(
    JSON.stringify(fixture.requests.at(-1).body),
    /synthetic-private-server-detail/,
  );
});

test("MCP connection failures are explicit and close the session without inference", async () => {
  fixture.mcpErrors = ["synthetic-secret-error"];
  await assert.rejects(
    runChatGPTCompletion(options({ mcpServers: [{}] })),
    (error) =>
      /MCP tools could not connect/.test(error.message) &&
      !error.message.includes("synthetic-secret"),
  );
  assert.equal(fixture.closed, 1);
  assert.equal(fixture.requests.length, 1);
});

test("already-aborted request makes no HTTP calls", async () => {
  const controller = new globalThis.AbortController();
  controller.abort();
  await assert.rejects(runChatGPTCompletion(options({ signal: controller.signal })), {
    name: "AbortError",
  });
  assert.equal(fixture.requests.length, 0);
});

test("account changes after a delta prevent tool execution", async () => {
  let calls = 0;
  addTool(async () => {
    calls++;
    return "unexpected";
  });
  fixture.responses.push(stream([delta("Starting"), completed([toolCall()])]));
  await assert.rejects(
    runChatGPTCompletion(options({ mcpServers: [{}], onDelta: () => fixture.account.abort() })),
    { name: "AbortError" },
  );
  assert.equal(calls, 0);
  assert.equal(fixture.closed, 1);
});

test("cancellation during a tool call stops the next round and closes the session", async () => {
  addTool(async () => {
    fixture.account.abort();
    return new Promise(() => {});
  });
  fixture.responses.push(stream([completed([toolCall()])]));
  await assert.rejects(runChatGPTCompletion(options({ mcpServers: [{}] })), { name: "AbortError" });
  assert.equal(fixture.requests.length, 2);
  assert.equal(fixture.closed, 1);
});

test("cancelled MCP discovery closes the eventual session", async () => {
  let finish;
  fixture.opening = new Promise((resolve) => {
    finish = resolve;
  });
  const pending = runChatGPTCompletion(options({ mcpServers: [{}] }));
  while (!fixture.opened) await new Promise((resolve) => globalThis.setImmediate(resolve));
  fixture.account.abort();
  await assert.rejects(pending, { name: "AbortError" });
  finish();
  await new Promise((resolve) => globalThis.setImmediate(resolve));
  assert.equal(fixture.closed, 1);
});

test("usage-limit failure after partial text rejects and points to ChatGPT Usage", async () => {
  for (const code of [
    "subscription_sharing_usage_limit_exceeded",
    "subscription_sharing_usage_unavailable",
  ]) {
    fixture.responses.push(
      stream([
        delta("Partial"),
        {
          type: "response.failed",
          response: { error: { code, message: "synthetic-private-error" } },
        },
      ]),
    );
    const deltas = [];
    await assert.rejects(
      runChatGPTCompletion(options({ onDelta: (text) => deltas.push(text) })),
      (error) =>
        /https:\/\/chatgpt.com\/settings\/usage/.test(error.message) &&
        !error.message.includes("synthetic-private"),
    );
    assert.deepEqual(deltas, ["Partial"]);
  }
  assert.equal(fixture.requests.filter((request) => request.method === "POST").length, 2);
});

test("incomplete, explicit error, malformed, and truncated streams reject despite deltas", async () => {
  for (const events of [
    [delta("Partial"), { type: "response.incomplete", response: { status: "incomplete" } }],
    [delta("Partial"), { type: "error", code: "server_error", message: "private" }],
    [delta("Partial"), "data: [DONE]"],
    [delta("Partial")],
    [delta("Partial"), "data: {broken"],
    [completed([], { status: "failed" })],
    [completed(), { type: "response.failed", response: { error: { code: "server_error" } } }],
  ]) {
    fixture.responses.push(stream(events, { trailing: true }));
    await assert.rejects(
      runChatGPTCompletion(options()),
      /incomplete|complete|completion|unreadable/,
    );
  }
});

test("HTTP admission errors and arbitrary response bodies are safe and never retried", async () => {
  for (const [status, body, match] of [
    [401, { detail: "synthetic-private-auth" }, /account or plan permission/],
    [403, { detail: "synthetic-private-policy" }, /restriction/],
    [503, { detail: "synthetic-private-routing" }, /temporarily unavailable/],
    [
      429,
      {
        error: { code: "subscription_sharing_usage_limit_exceeded", message: "synthetic-private" },
      },
      /Settings → Usage/,
    ],
    [
      400,
      {
        error: {
          code: "subscription_sharing_unsupported_capability",
          param: "tools",
          message: "synthetic-private",
        },
      },
      /does not support/,
    ],
    [500, "synthetic-private-proxy", /HTTP 500/],
  ]) {
    fixture.responses.push(
      typeof body === "string"
        ? new globalThis.Response(body, { status })
        : globalThis.Response.json(body, { status }),
    );
    const count = fixture.requests.length;
    await assert.rejects(
      runChatGPTCompletion(options()),
      (error) => match.test(error.message) && !error.message.includes("synthetic-private"),
    );
    assert.equal(fixture.requests.length - count, 2);
  }
});

test("fetch/redirect errors are sanitized without retries or alternate routes", async () => {
  fixture.fetch = async () => {
    throw new Error("synthetic-private-url-and-token");
  };
  await assert.rejects(
    listChatGPTModels(),
    (error) =>
      /Could not reach/.test(error.message) && !error.message.includes("synthetic-private"),
  );
  assert.equal(fixture.requests.length, 1);
});

test("eight-response tool bound rejects instead of accepting an unfinished task", async () => {
  let calls = 0;
  addTool(async () => {
    calls++;
    return "Continue";
  });
  for (let i = 0; i < 8; i++) fixture.responses.push(stream([completed([toolCall(`call-${i}`)])]));
  await assert.rejects(runChatGPTCompletion(options({ mcpServers: [{}] })), /tool round limit/);
  assert.equal(calls, 7);
  assert.equal(fixture.closed, 1);
  assert.equal(fixture.responses.length, 0);
});

test("oversized output is bounded before a delta reaches the UI", async () => {
  fixture.responses.push(stream([delta("x".repeat(1024 * 1024 + 1)), completed()]));
  let emitted = false;
  await assert.rejects(
    runChatGPTCompletion(
      options({
        onDelta: () => {
          emitted = true;
        },
      }),
    ),
    /text limit/,
  );
  assert.equal(emitted, false);
});

test("stream transport errors are sanitized and cancel the response body", async () => {
  let controller;
  fixture.responses.push(
    new globalThis.Response(
      new globalThis.ReadableStream({
        start(value) {
          controller = value;
        },
      }),
    ),
  );
  const pending = runChatGPTCompletion(options());
  while (fixture.requests.length < 2)
    await new Promise((resolve) => globalThis.setImmediate(resolve));
  controller.error(new Error("synthetic-private-stream-detail"));
  await assert.rejects(
    pending,
    (error) =>
      /stream was interrupted/.test(error.message) && !error.message.includes("synthetic-private"),
  );
  assert.equal(fixture.requests.length, 2);
});

test("total inference timeout aborts a stalled stream and releases its reader", async () => {
  const original = globalThis.AbortSignal.timeout;
  const deadlines = [];
  globalThis.AbortSignal.timeout = (milliseconds) => {
    const controller = new globalThis.AbortController();
    deadlines.push({ milliseconds, controller });
    return controller.signal;
  };
  let cancelled = 0;
  fixture.responses.push(
    new globalThis.Response(
      new globalThis.ReadableStream({
        cancel() {
          cancelled++;
        },
      }),
    ),
  );
  try {
    const pending = runChatGPTCompletion(options());
    while (fixture.requests.length < 2)
      await new Promise((resolve) => globalThis.setImmediate(resolve));
    assert.equal(deadlines[0].milliseconds, 5 * 60_000);
    deadlines[0].controller.abort(new globalThis.DOMException("Synthetic timeout", "TimeoutError"));
    await assert.rejects(pending, /timed out/);
    assert.equal(cancelled, 1);
  } finally {
    globalThis.AbortSignal.timeout = original;
  }
});

test("stream byte limit bounds events even without any output text", async () => {
  fixture.responses.push(new globalThis.Response(`: ${"x".repeat(8 * 1024 * 1024)}`));
  await assert.rejects(runChatGPTCompletion(options()), /size limit/);
});

test("diagnostic metadata preserves routing codes without serializing raw error bodies", async () => {
  fixture.responses.push(
    globalThis.Response.json(
      {
        error: {
          code: "subscription_sharing_invalid_user",
          param: "tools[0]",
          message: "synthetic-private-detail",
        },
      },
      { status: 401, headers: { "x-request-id": "req_synthetic" } },
    ),
  );
  await assert.rejects(runChatGPTCompletion(options()), (error) => {
    assert.equal(error.code, "subscription_sharing_invalid_user");
    assert.equal(error.status, 401);
    assert.equal(error.param, "tools[0]");
    assert.equal(error.requestId, "req_synthetic");
    assert.equal(error.bodyShape, "error");
    assert.equal(JSON.stringify(error), "{}");
    assert.doesNotMatch(error.message, /synthetic-private-detail/);
    return true;
  });
  fixture.responses.push(
    stream([
      {
        type: "response.failed",
        response: { error: { code: "subscription_sharing_invalid_user" } },
      },
    ]),
  );
  await assert.rejects(
    runChatGPTCompletion(options()),
    (error) => error.code === "subscription_sharing_invalid_user" && error.status === 200,
  );
});

test("a missing usage counter remains unknown across multiple completed rounds", async () => {
  addTool();
  fixture.responses.push(
    stream([completed([toolCall()])]),
    stream([completed([], { usage: { output_tokens: 5 } })]),
  );
  const result = await runChatGPTCompletion(options({ mcpServers: [{}] }));
  assert.equal(result.usage.inputTokens, null);
  assert.equal(result.usage.outputTokens, 8);
  assert.equal(result.usage.cacheReadTokens, null);
  assert.equal(result.usage.totalTokens, null);
});

test("multi-line SSE data fields and CR-only line endings are accepted", async () => {
  const json = JSON.stringify(completed());
  const split = json.indexOf(',"response"');
  fixture.responses.push(
    new globalThis.Response(
      `data: ${json.slice(0, split + 1)}\rdata: ${json.slice(split + 1)}\r\r`,
    ),
  );
  assert.equal((await runChatGPTCompletion(options())).text, "Done");
});

test("completed text fills a missing suffix but contradictory text cannot be accepted", async () => {
  fixture.responses.push(stream([delta("Hel"), completed([message("Hello")])]));
  const deltas = [];
  const result = await runChatGPTCompletion(options({ onDelta: (text) => deltas.push(text) }));
  assert.equal(result.text, "Hello");
  assert.deepEqual(deltas, ["Hel", "lo"]);
  fixture.responses.push(stream([delta("Different"), completed()]));
  await assert.rejects(runChatGPTCompletion(options()), /inconsistent response text/);
});

test("refusal text is surfaced with the same completion requirement", async () => {
  const refusal = {
    ...message(""),
    content: [{ type: "refusal", refusal: "I cannot help with that." }],
  };
  fixture.responses.push(
    stream([
      { type: "response.refusal.delta", delta: "I cannot help with that." },
      completed([refusal]),
    ]),
  );
  assert.equal((await runChatGPTCompletion(options())).text, "I cannot help with that.");
});
