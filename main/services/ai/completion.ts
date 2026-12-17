import { stepCountIs, streamText, tool } from "ai";

import {
  aggregateStepUsage,
  tokenUsage,
  type RequestUsage,
  type TokenUsage,
} from "../../../shared/ai-usage.js";
import { logger } from "../../platform/index.js";
import type { AIStreamChunk, McpServerConfig } from "../../shared-types.js";
import { getSettings } from "../settings-store.js";
import { isApiProvider } from "./api-keys.js";
import { apiLanguageModel, resolveApiModel } from "./api-providers.js";
import { captureChatGPTSession } from "./chatgpt-auth.js";
import { resolveChatGPTModel, runChatGPTCompletion } from "./chatgpt-provider.js";
import { isCancelled, runCliCompletion } from "./cli-providers.js";
import {
  effortProviderOptions,
  resolveFeatureEffort,
  withProviderOptions,
} from "./assistant-effort.js";
import { listCodexModels } from "./codex-models.js";
import { jsonSchemaInput } from "./json-schema-input.js";
import { openMcpSession, type McpSession } from "./mcp-client.js";
import { describeModel } from "./model-options.js";
import { apiPromptOptions } from "./prompt-cache.js";
import { resolveConfiguredProvider } from "./provider-resolution.js";
import { asError } from "./stream-error.js";
import { emitRequestUsage } from "./usage-events.js";

const RUN_TIMEOUT_MS = 3 * 60_000;
/** Tool lookups (e.g. reading a few Drive docs) take more steps and time than a plain answer. */
const RUN_WITH_TOOLS_TIMEOUT_MS = 5 * 60_000;
const MAX_TOOL_STEPS = 6;

export const PREP_MCP_HINT =
  "MCP tools from the user's own servers are connected. Use them to look up documents, notes or " +
  "files that are clearly related (for example a Drive search by meeting title or attendee). " +
  "Read only what you need. End with a line starting **Sources:** that names each file you " +
  "actually used, or say no matching files were found.";

/**
 * Antigravity and Grok take no per-run MCP configuration. The ChatGPT route opens every tool a
 * server offers, so unattended runs, which may only use read-only tools, give it none.
 */
export function completionMcpServers(provider: string, servers: McpServerConfig[]) {
  return provider === "gemini" || provider === "grok" || provider === "chatgpt" ? [] : servers;
}

/**
 * Prep prompts include event descriptions written by other people, so these unattended runs get
 * only the tools a server marks read-only.
 */
function readOnlyTools(session: McpSession | null) {
  return (session?.tools ?? []).filter((handle) => handle.readOnly);
}

function sessionTools(handles: McpSession["tools"]) {
  return Object.fromEntries(
    handles.map((handle) => [
      handle.qualifiedName,
      tool({
        description: `[${handle.server}] ${handle.description}`.slice(0, 1000),
        inputSchema: jsonSchemaInput(handle.inputSchema) as never,
        execute: async (args: unknown) => handle.call(args),
      }),
    ]),
  );
}

/**
 * One-shot generation through the selected CLI or API provider: the non-demo body of `ai:run`,
 * also used by Quick Capture in the main process.
 */
export async function runCompletion({
  system,
  prompt,
  expectedProvider,
  signal,
  onChunk,
  mcpServers = [],
}: {
  system: string;
  prompt: string;
  expectedProvider?: string;
  signal: AbortSignal;
  onChunk?: (chunk: AIStreamChunk) => void;
  /** The user's own MCP servers this run may call. Empty for a plain one-shot answer. */
  mcpServers?: McpServerConfig[];
}): Promise<{ text: string; usage?: RequestUsage }> {
  // Taken before the first await, so a ChatGPT account switch during setup cancels this run.
  const chatgptSignal = captureChatGPTSession(signal);
  const settings = await getSettings();
  if (!settings.ai.enabled || !settings.ai.providerChosen)
    throw new Error("Choose and enable an AI provider in Settings → AI first.");
  const provider = settings.ai.provider;
  if (expectedProvider !== undefined && expectedProvider !== provider)
    throw new Error("The AI provider changed. Try again to send with the current provider.");
  if (!(await resolveConfiguredProvider(provider)))
    throw new Error(`Set up ${provider} in Settings → AI before using it.`);
  const configured = completionMcpServers(provider, mcpServers);
  let session: McpSession | null = null;
  try {
    if (provider === "chatgpt") {
      const model = await resolveChatGPTModel(settings.ai.chatgptModel, chatgptSignal);
      const result = await runChatGPTCompletion({
        model,
        system,
        messages: [{ role: "user", content: prompt }],
        mcpServers: [],
        signal: chatgptSignal,
        onDelta: (text) => onChunk?.({ type: "delta", text }),
      });
      onChunk?.({
        type: "usage",
        ...result.usage,
        inputTokens: result.usage.inputTokens ?? 0,
        outputTokens: result.usage.outputTokens ?? 0,
        usage: result.usage,
        contextWindow: model.contextWindow,
      });
      emitRequestUsage(result.usage);
      return result;
    }
    session = configured.length ? await openMcpSession(configured) : null;
    const handles = readOnlyTools(session);
    const servers = configured.filter((server) =>
      handles.some((handle) => handle.server === server.name),
    );
    const runSystem = servers.length ? `${system}\n\n${PREP_MCP_HINT}` : system;
    if (isApiProvider(provider)) {
      const tools = sessionTools(handles);
      const toolNames = new Map(
        handles.map((handle) => [handle.qualifiedName, `${handle.server}: ${handle.tool}`]),
      );
      const model = await resolveApiModel(provider, settings.ai);
      const languageModel = await apiLanguageModel(provider, model.id);
      // Timed from just before the provider call, so setup work is not counted.
      const startedAt = Date.now();
      const result = streamText({
        model: languageModel,
        ...withProviderOptions(
          apiPromptOptions(
            provider,
            model.id,
            runSystem,
            [{ role: "user", content: prompt }],
            "explicit",
          ),
          effortProviderOptions(provider, resolveFeatureEffort(settings.ai, provider, model.id)),
        ),
        ...(handles.length
          ? {
              tools,
              stopWhen: stepCountIs(MAX_TOOL_STEPS),
              // The last step must answer: a tool call there would end the run with no answer.
              prepareStep: ({ stepNumber }: { stepNumber: number }) =>
                stepNumber >= MAX_TOOL_STEPS - 1 ? { toolChoice: "none" as const } : undefined,
            }
          : {}),
        maxOutputTokens: 4000,
        abortSignal: signal,
      });
      let text = "";
      const steps: TokenUsage[] = [];
      let resolvedModelId: string | null = null;
      let requestUsage: RequestUsage | undefined;
      for await (const rawPart of result.fullStream) {
        const part = rawPart as {
          type: string;
          text?: string;
          toolCallId?: string;
          toolName?: string;
          error?: unknown;
          usage?: Parameters<typeof tokenUsage>[0];
          response?: { modelId?: string };
        };
        if (part.type === "error") throw asError(part.error);
        if (part.type === "start-step" && text && !text.endsWith("\n\n")) {
          text += "\n\n";
          onChunk?.({ type: "delta", text: "\n\n" });
        }
        if (part.type === "tool-call")
          onChunk?.({
            type: "tool",
            id: part.toolCallId ?? "",
            name: toolNames.get(part.toolName ?? "") ?? part.toolName,
            status: "running",
          });
        if (part.type === "tool-result" || part.type === "tool-error")
          onChunk?.({
            type: "tool",
            id: part.toolCallId ?? "",
            status: part.type === "tool-result" ? "success" : "error",
          });
        if (part.type === "text-delta") {
          text += part.text ?? "";
          onChunk?.({ type: "delta", text: part.text ?? "" });
        }
        if (part.type === "finish-step") {
          steps.push(tokenUsage(part.usage ?? {}, provider));
          if (part.response?.modelId) resolvedModelId = part.response.modelId;
        }
        // An aborted request ends with an "abort" part instead, so it records no usage.
        if (part.type === "finish") {
          requestUsage = {
            ...aggregateStepUsage(steps),
            modelId: resolvedModelId,
            requestedModelId: model.id,
            route: provider,
            durationMs: Date.now() - startedAt,
          };
          onChunk?.({
            type: "usage",
            ...requestUsage,
            inputTokens: requestUsage.inputTokens ?? 0,
            outputTokens: requestUsage.outputTokens ?? 0,
            usage: requestUsage,
            contextWindow: model.contextWindow,
          });
        }
      }
      emitRequestUsage(requestUsage);
      return { text, usage: requestUsage };
    }
    // The CLI opens its own connections; this session only listed the read-only tools.
    await session?.close();
    session = null;
    let usage: RequestUsage | undefined;
    let modelId: string | null = null;
    // Pass Codex's catalog default explicitly, just as the Assistant does.
    const codexModels =
      provider === "codex" && !settings.ai.codexModel
        ? await listCodexModels().catch(() => [])
        : [];
    const requestedModelId = describeModel(settings.ai, codexModels, provider).id;
    const startedAt = Date.now();
    const text = await runCliCompletion({
      provider,
      codexModel: provider === "codex" ? (requestedModelId ?? undefined) : undefined,
      system: runSystem,
      prompt,
      mcpServers: servers,
      mcpTools: Object.fromEntries(
        servers.map((server) => [
          server.id,
          handles.filter((handle) => handle.server === server.name).map((handle) => handle.tool),
        ]),
      ),
      signal: signal,
      timeoutMs: servers.length ? RUN_WITH_TOOLS_TIMEOUT_MS : RUN_TIMEOUT_MS,
      onDelta: (text) => onChunk?.({ type: "delta", text }),
      onTool: (event) => onChunk?.({ type: "tool", ...event }),
      onModel: (id) => {
        modelId = id;
      },
      onUsage: (counts) => {
        usage = {
          ...tokenUsage(counts),
          modelId,
          requestedModelId,
          route: provider,
          durationMs: Date.now() - startedAt,
        };
        onChunk?.({
          type: "usage",
          ...usage,
          inputTokens: usage.inputTokens ?? counts.displayInputTokens ?? 0,
          outputTokens: usage.outputTokens ?? 0,
          usage,
          contextWindow: null,
        });
      },
    });
    emitRequestUsage(usage);
    return { text, usage };
  } catch (error) {
    if (!isCancelled(error))
      logger.error("ai", "ai:run failed", {
        message: (error as Error).message,
      });
    throw error;
  } finally {
    await session?.close();
  }
}
