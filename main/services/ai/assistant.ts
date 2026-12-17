import {
  aggregateStepUsage,
  tokenUsage,
  type RequestUsage,
  type TokenUsage,
} from "../../../shared/ai-usage.js";
import { oneLine } from "../../../shared/ai-snapshot.js";
import { apiPromptOptions, insertIntoSnapshot, withCurrentSnapshot } from "./prompt-cache.js";
import { stepCountIs, streamText, tool } from "ai";

import { logger } from "../../platform/index.js";

import type {
  AIStreamChunk,
  ApiModelInfo,
  AssistantMessageInput,
  AssistantModelInfo,
  AssistantResult,
} from "../../shared-types.js";
import { demoAssistantReply, isDemoMode } from "../demo-data.js";
import { createAssistantMcpTransport } from "../mcp-http-server.js";
import { getMcpServers, getSettings } from "../settings-store.js";
import { isApiProvider } from "./api-keys.js";
import { apiLanguageModel, resolveApiModel } from "./api-providers.js";
import { attachmentContext } from "./attachments.js";
import { runCliCompletion, type CliUsage } from "./cli-providers.js";
import { captureChatGPTSession } from "./chatgpt-auth.js";
import { runChatGPTCompletion } from "./chatgpt-provider.js";
import { listCodexModels } from "./codex-models.js";
import {
  claudeDisplayName,
  describeModel,
  modelSystemNote,
  rememberClaudeModel,
} from "./model-options.js";
import {
  assistantEffortLabel,
  effortProviderOptions,
  resolveAssistantEffort,
  withAssistantEffort,
  withProviderOptions,
} from "./assistant-effort.js";
import { resolveAssistantMcpServers } from "./assistant-mcp.js";
import { resolveConfiguredProvider } from "./provider-resolution.js";
import { jsonSchemaInput } from "./json-schema-input.js";
import { openMcpSession, type McpSession } from "./mcp-client.js";
import { asError } from "./stream-error.js";
import { emitRequestUsage } from "./usage-events.js";

const ASSISTANT_TIMEOUT_MS = 5 * 60_000;

function transcript(messages: AssistantMessageInput[]): string {
  const history = messages.slice(0, -1);
  const latest = messages[messages.length - 1];
  const lines = history.map(
    (message) => `${message.role === "user" ? "User" : "Assistant"}: ${message.content}`,
  );
  return `${lines.length ? `Conversation so far:\n${lines.join("\n\n")}\n\n` : ""}User's latest message:\n${latest?.content ?? ""}`;
}

const MCP_HINT = "MCP tools are connected; use them when they help.";

/** MCP errors quote remote servers, so they are untrusted text inside the snapshot block. */
function mcpErrorSection(errors: string[]): string {
  return `## MCP servers\nCould not be reached (text reported by the servers): ${errors.map(oneLine).join("; ")}`;
}

/** The snapshot for an API request, with the MCP status folded in. */
function apiSnapshot(snapshot: string | undefined, session: McpSession | null): string | undefined {
  if (session?.errors.length) return insertIntoSnapshot(snapshot, mcpErrorSection(session.errors));
  if (session?.tools.length) return [snapshot, MCP_HINT].filter(Boolean).join("\n\n");
  return snapshot;
}

export async function runAssistant(
  params: {
    messages: AssistantMessageInput[];
    expectedProvider?: string;
    system: string;
    snapshot?: string;
    attachments?: string[];
  },
  send: (chunk: AIStreamChunk) => void,
  signal: AbortSignal,
  chatgptSignal = captureChatGPTSession(signal),
): Promise<AssistantResult> {
  if (isDemoMode()) {
    const text = demoAssistantReply(params.messages[params.messages.length - 1]?.content ?? "");
    if (!signal.aborted) send({ type: "delta", text });
    return { text };
  }
  const settings = await getSettings();
  if (!settings.ai.enabled || !settings.ai.providerChosen) return { blocked: "not-configured" };
  const selectedProvider = settings.ai.assistantProvider || settings.ai.provider;
  if (params.expectedProvider !== undefined && params.expectedProvider !== selectedProvider)
    throw new Error("The AI provider changed. Try again to send with the current provider.");
  const provider = await resolveConfiguredProvider(selectedProvider);
  if (!provider) return { blocked: "not-configured" };
  const codexModels = provider === "codex" ? await listCodexModels().catch(() => []) : [];
  const describe = (apiModel?: ApiModelInfo) => {
    // The composer's effort is checked against the model that will run.
    const effort = resolveAssistantEffort(settings.ai, provider, codexModels, apiModel?.id);
    const described = describeModel(
      withAssistantEffort(settings.ai, provider, effort),
      codexModels,
      provider,
      apiModel,
    );
    // The CLI model note carries the level sent. API notes omit it to keep the cached prefix.
    const model = {
      ...described,
      effortLabel: assistantEffortLabel(
        settings.ai,
        provider,
        codexModels,
        apiModel?.id,
        isApiProvider(provider) ? effort : (described.effort ?? ""),
      ),
    };
    return { model, effort };
  };
  const preparePrompt = async (model: AssistantModelInfo) => {
    send({ type: "meta", model });
    const attached = params.attachments?.length ? await attachmentContext(params.attachments) : "";
    if (attached) {
      const last = params.messages[params.messages.length - 1];
      params = {
        ...params,
        messages: [...params.messages.slice(0, -1), { ...last, content: last.content + attached }],
      };
    }
    return {
      system: params.system + modelSystemNote(model),
      messages: withCurrentSnapshot(params.messages, params.snapshot),
    };
  };
  // Antigravity and Grok answer from the snapshot alone.
  const loadServers = async () =>
    provider === "gemini" || provider === "grok"
      ? []
      : resolveAssistantMcpServers(
          settings.ai.useMcpInAssistant,
          settings.ai.useMcpInAssistant ? await getMcpServers() : [],
        );

  if (provider === "chatgpt") {
    const { text, usage, model } = await runChatGPTCompletion({
      model: settings.ai.chatgptModel,
      signal: chatgptSignal,
      onDelta: (text) => send({ type: "delta", text }),
      onTool: (event) => send({ type: "tool", ...event }),
      prepare: async (apiModel, signal) => {
        const prompt = await preparePrompt(describe(apiModel).model);
        signal.throwIfAborted();
        return { ...prompt, mcpServers: await loadServers() };
      },
    });
    send({
      type: "usage",
      ...usage,
      inputTokens: usage.inputTokens ?? 0,
      outputTokens: usage.outputTokens ?? 0,
      usage,
      contextWindow: model.contextWindow,
    });
    return { text, usage };
  }

  const apiModel = isApiProvider(provider)
    ? await resolveApiModel(provider, settings.ai)
    : undefined;
  const { model, effort } = describe(apiModel);
  const { system, messages } = await preparePrompt(model);
  let requestUsage: RequestUsage | undefined;
  let resolvedModelId: string | null = null;
  let replyModel: AssistantModelInfo = model;
  // Each route starts its clock immediately before the provider call, so setup work is not counted.
  const reportUsage = (usage: CliUsage, startedAt: number) => {
    requestUsage = {
      ...tokenUsage(usage),
      modelId: resolvedModelId,
      requestedModelId: model.id,
      route: provider,
      durationMs: Date.now() - startedAt,
    };
    send({
      type: "usage",
      ...requestUsage,
      inputTokens: requestUsage.inputTokens ?? usage.displayInputTokens ?? 0,
      outputTokens: requestUsage.outputTokens ?? 0,
      usage: requestUsage,
      contextWindow: model.contextWindow,
    });
  };
  const servers = await loadServers();

  if (
    provider === "claude" ||
    provider === "codex" ||
    provider === "gemini" ||
    provider === "grok"
  ) {
    const startedAt = Date.now();
    const text = await runCliCompletion({
      provider,
      system: system + (servers.length ? `\n\n${MCP_HINT}` : ""),
      codexModel: provider === "codex" ? (model.id ?? undefined) : undefined,
      effort,
      onModel: (id) => {
        if (provider === "claude") rememberClaudeModel(settings.ai.claudeModel, id);
        resolvedModelId = id;
        const name =
          provider === "claude" ? claudeDisplayName(settings.ai.claudeModel, id) : model.name;
        replyModel = { ...model, id, name };
        send({ type: "meta", model: replyModel });
      },
      onUsage: (usage) => reportUsage(usage, startedAt),
      prompt: transcript(messages),
      mcpServers: servers,
      signal,
      timeoutMs: ASSISTANT_TIMEOUT_MS,
      onDelta: (text) => send({ type: "delta", text }),
      onTool: (event) => send({ type: "tool", ...event }),
    });
    emitRequestUsage(requestUsage);
    return { text, usage: requestUsage, model: replyModel };
  }

  const session = servers.length
    ? await openMcpSession(servers, (config) => createAssistantMcpTransport(config, provider))
    : null;
  try {
    const displayNames = new Map(
      session?.tools.map((handle) => [handle.qualifiedName, `${handle.server}: ${handle.tool}`]),
    );
    const tools = Object.fromEntries(
      (session?.tools ?? []).map((handle) => [
        handle.qualifiedName,
        tool({
          description: `[${handle.server}] ${handle.description}`.slice(0, 1000),
          inputSchema: jsonSchemaInput(handle.inputSchema) as never,
          execute: async (args: unknown) => handle.call(args),
        }),
      ]),
    );

    // The CLI branch above returns first, so reaching here means an API-key provider.
    if (!apiModel || !isApiProvider(provider))
      throw new Error(`No model available for ${provider}.`);
    const languageModel = await apiLanguageModel(provider, apiModel.id);
    const startedAt = Date.now();
    const result = streamText({
      model: languageModel,
      ...withProviderOptions(
        apiPromptOptions(
          provider,
          apiModel?.id ?? "",
          system,
          withCurrentSnapshot(params.messages, apiSnapshot(params.snapshot, session)),
          "implicit",
        ),
        effortProviderOptions(provider, effort),
      ),
      tools,
      stopWhen: stepCountIs(8),
      maxOutputTokens: 4000,
      abortSignal: signal,
    });

    let text = "";
    const steps: TokenUsage[] = [];
    for await (const rawPart of result.fullStream) {
      const part = rawPart as {
        type: string;
        text?: string;
        textDelta?: string;
        toolCallId?: string;
        toolName?: string;
        error?: unknown;
        usage?: Parameters<typeof tokenUsage>[0];
        response?: { modelId?: string };
      };
      switch (part.type) {
        case "text-delta": {
          const delta = part.text ?? part.textDelta ?? "";
          text += delta;
          send({ type: "delta", text: delta });
          break;
        }
        case "start-step":
          if (text && !text.endsWith("\n\n")) {
            text += "\n\n";
            send({ type: "delta", text: "\n\n" });
          }
          break;
        case "tool-call":
          send({
            type: "tool",
            id: part.toolCallId ?? "",
            name: displayNames.get(part.toolName ?? "") ?? part.toolName,
            status: "running",
          });
          break;
        case "tool-result":
          send({ type: "tool", id: part.toolCallId ?? "", status: "success" });
          break;
        case "tool-error":
          send({ type: "tool", id: part.toolCallId ?? "", status: "error" });
          break;
        case "finish-step":
          steps.push(tokenUsage(part.usage ?? {}, provider));
          if (part.response?.modelId) resolvedModelId = part.response.modelId;
          // Providers can answer as a dated snapshot of the requested model; name the one that ran.
          if (resolvedModelId && resolvedModelId !== replyModel.id) {
            replyModel = { ...model, id: resolvedModelId };
            send({ type: "meta", model: replyModel });
          }
          break;
        case "finish":
          reportUsage(aggregateStepUsage(steps), startedAt);
          break;
        case "error":
          throw asError(part.error);
      }
    }
    emitRequestUsage(requestUsage);
    return { text, usage: requestUsage, model: replyModel };
  } catch (error) {
    logger.error("ai", "Assistant request failed", error);
    throw error;
  } finally {
    await session?.close();
  }
}
