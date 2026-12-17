import type { ReadableStreamReadResult } from "node:stream/web";
import {
  aggregateStepUsage,
  tokenUsage,
  type RequestUsage,
  type TokenUsage,
} from "../../../shared/ai-usage.js";
import type {
  ApiModelInfo,
  AssistantMessageInput,
  McpServerConfig,
  ToolCallStatus,
} from "../../shared-types.js";
import { withChatGPTAccess } from "./chatgpt-auth.js";
import { openMcpSession, type McpSession } from "./mcp-client.js";

const API_ORIGIN = "https://api.openai.com/v1";
const REQUEST_TIMEOUT_MS = 5 * 60_000;
const MAX_STREAM_BYTES = 8 * 1024 * 1024;
const MAX_TEXT_LENGTH = 1024 * 1024;
const TOOL_NAMESPACE = "dayboard_mcp";

type RecordValue = Record<string, unknown>;

function record(value: unknown): RecordValue | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as RecordValue)
    : null;
}

function cancelled(signal: AbortSignal): void {
  if (!signal.aborted) return;
  if (signal.reason instanceof Error && signal.reason.name === "TimeoutError")
    throw new Error("The ChatGPT request timed out. Try again.");
  throw new DOMException("The ChatGPT request was cancelled.", "AbortError");
}

/** MCP operations do not accept AbortSignal; stop awaiting them and close the session. */
function interruptible<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      try {
        cancelled(signal);
      } catch (error) {
        reject(error);
      }
    };
    signal.addEventListener("abort", abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
  });
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("ChatGPT returned an unreadable response. Try again.");
  }
}

function responseError(code: unknown, status?: number): Error {
  switch (code) {
    case "subscription_sharing_usage_limit_exceeded":
      return new Error(
        "ChatGPT plan sharing has reached a usage limit. Review ChatGPT Settings → Usage (https://chatgpt.com/settings/usage) before trying again.",
      );
    case "subscription_sharing_usage_unavailable":
      return new Error(
        "ChatGPT could not check plan usage. Try again later and review ChatGPT Settings → Usage (https://chatgpt.com/settings/usage).",
      );
    case "subscription_sharing_user_not_eligible":
      return new Error("ChatGPT plan usage is unavailable for this account or workspace policy.");
    case "subscription_sharing_unsupported_capability":
      return new Error(
        "ChatGPT plan usage does not support this request or its tools. Choose another available model or disable the affected tools in Settings → AI.",
      );
    case "subscription_sharing_route_not_supported":
      return new Error(
        "ChatGPT plan usage is unavailable on this route. Update DayBoard and try again.",
      );
    case "chatpass_v2_scope_not_authorized":
    case "chatpass_v2_invalid_authorization_context":
      return new Error(
        "ChatGPT plan permission was not accepted. Check the ChatGPT connection in Settings → AI.",
      );
    case "subscription_sharing_invalid_user":
      return new Error(
        "ChatGPT could not validate the selected account. Check the ChatGPT connection in Settings → AI.",
      );
    case "subscription_sharing_user_unavailable":
      return new Error("ChatGPT account information is temporarily unavailable. Try again later.");
  }
  if (status === 401)
    return new Error(
      "ChatGPT did not accept the account or plan permission. Check the connection in Settings → AI.",
    );
  if (status === 403)
    return new Error(
      "ChatGPT blocked this request because of an account, region, or permission restriction.",
    );
  if (status === 429)
    return new Error(
      "ChatGPT is limiting requests. Review ChatGPT Settings → Usage (https://chatgpt.com/settings/usage) and try again later.",
    );
  if (status === 503)
    return new Error("ChatGPT plan routing is temporarily unavailable. Try again later.");
  return new Error(
    status
      ? `ChatGPT request failed (HTTP ${status}). Try again later.`
      : "ChatGPT could not complete the response. Try again.",
  );
}

/** Keep routing diagnostics available without copying remote messages into logs or UI. */
function diagnosedError(
  error: RecordValue | null,
  response: Response,
  bodyShape: "error" | "detail" | "other",
): Error {
  const safeField = (value: unknown) =>
    typeof value === "string" && /^[a-zA-Z0-9_.[\]-]{1,160}$/.test(value) ? value : null;
  return Object.defineProperties(
    responseError(error?.code, response.ok ? undefined : response.status),
    {
      status: { value: response.status },
      code: { value: safeField(error?.code) },
      param: { value: safeField(error?.param) },
      requestId: { value: safeField(response.headers.get("x-request-id")) },
      bodyShape: { value: bodyShape },
    },
  );
}

async function readChunk(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  signal: AbortSignal,
): Promise<ReadableStreamReadResult<Uint8Array>> {
  try {
    const chunk = await interruptible(reader.read(), signal);
    cancelled(signal);
    return chunk;
  } catch {
    cancelled(signal);
    throw new Error("The ChatGPT stream was interrupted. Try again.");
  }
}

async function readBody(response: Response, signal: AbortSignal, limit: number): Promise<string> {
  if (!response.body) throw new Error("ChatGPT returned an empty response.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await readChunk(reader, signal);
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > limit) throw new Error("The ChatGPT response exceeded DayBoard's size limit.");
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function request(
  path: "/models" | "/responses",
  token: string,
  signal: AbortSignal,
  body?: RecordValue,
): Promise<Response> {
  cancelled(signal);
  let response: Response;
  try {
    response = await interruptible(
      fetch(`${API_ORIGIN}${path}`, {
        method: body ? "POST" : "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: body ? "text/event-stream" : "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        signal,
        redirect: "error",
        credentials: "omit",
      }),
      signal,
    );
  } catch {
    cancelled(signal);
    throw new Error("Could not reach ChatGPT. Check your connection and try again.");
  }
  if (!response.ok) {
    let body: RecordValue | null = null;
    try {
      body = record(parseJson(await readBody(response, signal, 64 * 1024)));
    } catch {
      cancelled(signal);
    }
    throw diagnosedError(
      record(body?.error),
      response,
      body?.error ? "error" : body?.detail ? "detail" : "other",
    );
  }
  return response;
}

async function modelsForAccount(token: string, signal: AbortSignal): Promise<ApiModelInfo[]> {
  const response = await request("/models", token, signal);
  const body = record(parseJson(await readBody(response, signal, 2 * 1024 * 1024)));
  if (!Array.isArray(body?.models)) throw new Error("ChatGPT returned an invalid model catalog.");
  return body.models.flatMap((value) => {
    const model = record(value);
    if (model?.visibility !== "list") return [];
    if (typeof model.slug !== "string" || !model.slug || typeof model.display_name !== "string")
      throw new Error("ChatGPT returned an invalid model catalog.");
    return [
      {
        id: model.slug,
        name: model.display_name,
        contextWindow:
          typeof model.context_window === "number" &&
          Number.isSafeInteger(model.context_window) &&
          model.context_window > 0
            ? model.context_window
            : null,
      },
    ];
  });
}

function chooseModel(models: ApiModelInfo[], chosen: string): ApiModelInfo {
  const model = chosen ? models.find((entry) => entry.id === chosen) : models[0];
  if (!model)
    throw new Error(
      "The selected ChatGPT model is unavailable for this account. Refresh models in Settings → AI and choose an available model.",
    );
  return model;
}

export async function listChatGPTModels(signal?: AbortSignal): Promise<ApiModelInfo[]> {
  return withChatGPTAccess(
    (token, signal) => modelsForAccount(token, signal),
    signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
  );
}

export async function resolveChatGPTModel(
  chosen: string,
  signal?: AbortSignal,
): Promise<ApiModelInfo> {
  return chooseModel(await listChatGPTModels(signal), chosen);
}

interface CompletionInput {
  system: string;
  messages: AssistantMessageInput[];
  mcpServers: McpServerConfig[];
}

type CompletionOptions = {
  model: string | ApiModelInfo;
  signal: AbortSignal;
  onDelta: (text: string) => void;
  onTool?: (event: { id: string; name?: string; status: ToolCallStatus }) => void;
} & (
  | CompletionInput
  | { prepare: (model: ApiModelInfo, signal: AbortSignal) => Promise<CompletionInput> }
);

async function readStream(
  response: Response,
  signal: AbortSignal,
  budget: { bytes: number },
  onDelta: (text: string) => void,
): Promise<RecordValue> {
  if (!response.body) throw new Error("ChatGPT returned an empty stream.");
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let completed: RecordValue | null = null;
  const event = () => {
    if (!data.length) return;
    const json = data.join("\n");
    data = [];
    if (json === "[DONE]") return;
    const value = record(parseJson(json));
    if (!value || typeof value.type !== "string")
      throw new Error("ChatGPT returned an invalid stream event.");
    if (value.type === "error" || value.type === "response.failed") {
      const error = record(record(value.response)?.error) ?? record(value.error) ?? value;
      throw diagnosedError(error, response, "error");
    }
    if (value.type === "response.incomplete")
      throw new Error("ChatGPT returned an incomplete response. Try again.");
    if (value.type === "response.completed") {
      const final = record(value.response);
      if (completed || final?.status !== "completed" || !Array.isArray(final.output))
        throw new Error("ChatGPT returned an invalid completion event.");
      completed = final;
    } else if (
      value.type === "response.output_text.delta" ||
      value.type === "response.refusal.delta"
    ) {
      if (completed || typeof value.delta !== "string")
        throw new Error("ChatGPT returned an invalid text event.");
      onDelta(value.delta);
      cancelled(signal);
    }
  };
  const line = (value: string) => {
    if (!value) event();
    else if (value.startsWith("data:")) data.push(value.slice(5).replace(/^ /, ""));
  };
  try {
    for (;;) {
      const { value, done } = await readChunk(reader, signal);
      if (value) {
        budget.bytes += value.byteLength;
        if (budget.bytes > MAX_STREAM_BYTES)
          throw new Error("The ChatGPT response exceeded DayBoard's size limit.");
      }
      buffer += decoder.decode(value, { stream: !done });
      let match: RegExpExecArray | null;
      while ((match = /\r\n|\r|\n/.exec(buffer))) {
        // A CR at a chunk boundary might be the first half of CRLF.
        if (!done && match[0] === "\r" && match.index === buffer.length - 1) break;
        line(buffer.slice(0, match.index));
        buffer = buffer.slice(match.index + match[0].length);
      }
      if (done) {
        if (buffer) line(buffer);
        event();
        if (!completed) throw new Error("The ChatGPT stream ended before completion. Try again.");
        return completed;
      }
    }
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

function toolArguments(value: unknown): RecordValue {
  if (typeof value !== "string") throw new Error("ChatGPT returned invalid tool arguments.");
  try {
    const args = JSON.parse(value, (key, item: unknown) => {
      if (key === "__proto__" || key === "constructor" || key === "prototype") throw new Error();
      return item;
    });
    if (record(args)) return args;
  } catch {
    /* Never include model-supplied arguments in errors. */
  }
  throw new Error("ChatGPT returned invalid tool arguments.");
}

export async function runChatGPTCompletion(
  options: CompletionOptions,
): Promise<{ text: string; usage: RequestUsage; model: ApiModelInfo }> {
  const startedAt = Date.now();
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(REQUEST_TIMEOUT_MS)]);
  return withChatGPTAccess(async (token, accessSignal) => {
    let session: McpSession | null = null;
    try {
      const chosen = typeof options.model === "string" ? options.model : options.model.id;
      const catalogSignal = AbortSignal.any([accessSignal, AbortSignal.timeout(20_000)]);
      const model = chooseModel(await modelsForAccount(token, catalogSignal), chosen);
      cancelled(accessSignal);
      const setupStartedAt = Date.now();
      const { system, messages, mcpServers } =
        "prepare" in options
          ? await interruptible(options.prepare({ ...model }, accessSignal), accessSignal)
          : options;
      const setupDurationMs = Date.now() - setupStartedAt;
      cancelled(accessSignal);
      if (mcpServers.length) {
        const opening = openMcpSession(mcpServers).catch(() => {
          throw new Error(
            "MCP tools could not connect. Check the MCP servers in Settings → AI and try again.",
          );
        });
        void opening.then(
          (opened) => {
            if (accessSignal.aborted) return opened.close().catch(() => undefined);
          },
          () => undefined,
        );
        session = await interruptible(opening, accessSignal);
        cancelled(accessSignal);
        if (session.errors.length)
          throw new Error(
            "Some MCP tools could not connect. Check the MCP servers in Settings → AI and try again.",
          );
      }
      const handles = new Map((session?.tools ?? []).map((tool) => [tool.qualifiedName, tool]));
      const tools = handles.size
        ? [
            {
              type: "namespace",
              name: TOOL_NAMESPACE,
              description: "Tools connected to the DayBoard assistant.",
              tools: [...handles.values()].map((tool) => ({
                type: "function",
                name: tool.qualifiedName,
                description: tool.description,
                parameters: tool.inputSchema,
                strict: false,
              })),
            },
          ]
        : undefined;
      const input: RecordValue[] = messages.map((message) => ({
        role: message.role,
        content: message.content,
      }));
      const steps: TokenUsage[] = [];
      const called = new Set<string>();
      const budget = { bytes: 0 };
      let text = "";
      const emit = (delta: string) => {
        cancelled(accessSignal);
        if (text.length + delta.length > MAX_TEXT_LENGTH)
          throw new Error("The ChatGPT response exceeded DayBoard's text limit.");
        text += delta;
        options.onDelta(delta);
        cancelled(accessSignal);
      };
      for (let round = 0; round < 8; round++) {
        const response = await request("/responses", token, accessSignal, {
          model: model.id,
          instructions: system,
          input,
          store: false,
          stream: true,
          ...(tools ? { tools, parallel_tool_calls: false } : {}),
        });
        const before = text.length;
        const completed = await readStream(response, accessSignal, budget, emit);
        steps.push(tokenUsage({ raw: record(completed.usage) ?? {} }, "openai"));
        const output = (completed.output as unknown[]).map((value) => {
          const item = record(value);
          if (!item || !["message", "reasoning", "function_call"].includes(String(item.type)))
            throw new Error("ChatGPT returned an unsupported output item.");
          return item;
        });
        let finalText = "";
        for (const item of output) {
          if (item.type !== "message" || !Array.isArray(item.content)) continue;
          for (const part of item.content) {
            const content = record(part);
            if (content?.type === "output_text" && typeof content.text === "string")
              finalText += content.text;
            else if (content?.type === "refusal" && typeof content.refusal === "string")
              finalText += content.refusal;
          }
        }
        const streamedText = text.slice(before);
        if (!finalText.startsWith(streamedText))
          throw new Error("ChatGPT returned inconsistent response text. Try again.");
        if (finalText.length > streamedText.length) emit(finalText.slice(streamedText.length));
        const calls = output
          .filter((item) => item.type === "function_call")
          .map((call) => {
            const tool = typeof call.name === "string" ? handles.get(call.name) : undefined;
            if (
              call.namespace !== TOOL_NAMESPACE ||
              !tool ||
              typeof call.call_id !== "string" ||
              !call.call_id ||
              called.has(call.call_id)
            )
              throw new Error("ChatGPT requested an unknown or repeated tool call.");
            called.add(call.call_id);
            if (called.size > 64) throw new Error("ChatGPT reached DayBoard's tool call limit.");
            return { id: call.call_id, tool, args: toolArguments(call.arguments) };
          });
        if (!calls.length)
          return {
            text,
            model,
            usage: {
              ...aggregateStepUsage(steps),
              route: "chatgpt",
              requestedModelId: model.id,
              modelId: typeof completed.model === "string" ? completed.model : null,
              durationMs: Date.now() - startedAt - setupDurationMs,
            },
          };
        if (round === 7)
          throw new Error("ChatGPT reached DayBoard's tool round limit. Try a smaller request.");
        // Replay all output, including encrypted reasoning and assistant phase, with store:false.
        input.push(...output);
        for (const { id, tool, args } of calls) {
          cancelled(accessSignal);
          options.onTool?.({ id, name: tool.tool, status: "running" });
          let result: string;
          try {
            cancelled(accessSignal);
            result = await interruptible(tool.call(args), accessSignal);
            cancelled(accessSignal);
            options.onTool?.({
              id,
              name: tool.tool,
              status: result.startsWith("Tool error:") ? "error" : "success",
            });
          } catch {
            options.onTool?.({ id, name: tool.tool, status: "error" });
            cancelled(accessSignal);
            result = "Tool error: The connected tool could not complete this request.";
          }
          input.push({
            type: "function_call_output",
            call_id: id,
            output: result.slice(0, 12_000),
          });
        }
      }
      throw new Error("ChatGPT reached DayBoard's tool round limit.");
    } catch (error) {
      cancelled(accessSignal);
      throw error;
    } finally {
      if (session)
        await interruptible(session.close(), AbortSignal.timeout(5_000)).catch(() => undefined);
    }
  }, signal);
}
