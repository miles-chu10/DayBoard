import type { RequestUsage } from "../../shared/ai-usage";
import { useEffect, useRef, useState } from "react";
import type { AIProvider, AIStreamChunk, AssistantModelInfo } from "@main/shared-types";

import { errorMessage } from "./ipc";

/** User-facing text for an `AssistantResult`'s `blocked` code (see `runAssistant`). */
export const BLOCKED_MESSAGE: Record<string, string> = {
  "not-configured": "Set up AI in Settings to use this feature.",
};

interface RunOptions {
  system: string;
  /** A function gathers its data first; stopping the run meanwhile aborts its signal. */
  prompt: string | ((signal: AbortSignal) => Promise<string>);
  /** Provider used to decide which source data belongs in this prompt. */
  expectedProvider?: AIProvider;
  maxOutputTokens: number;
  /** Adds the user's saved memories to the prompt (reply drafts, briefings, meeting prep). */
  memory?: boolean;
  /** Lets the run call the user's enabled MCP servers when Settings → MCP allows it. */
  useMcp?: boolean;
}

interface CliState {
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
}

/** One streaming AI request using the provider chosen in Settings, run through the backend. */
export function useAITask() {
  const [output, setOutput] = useState("");
  const [usage, setUsage] = useState<RequestUsage | null>(null);
  // The model the provider reports for this reply; null until (and unless) it says.
  const [model, setModel] = useState<AssistantModelInfo | null>(null);
  const [cli, setCli] = useState<CliState>({ status: "idle", error: null });
  const streamRef = useRef<string | null>(null);
  const gatheringRef = useRef<AbortController | null>(null);

  useEffect(
    () => () => {
      if (!streamRef.current) return;
      window.dayboard.ipc.cancelStream(streamRef.current);
      // Also ends a run still gathering its prompt, so it never reaches the provider.
      gatheringRef.current?.abort();
      streamRef.current = null;
      setCli({ status: "idle", error: null });
    },
    [],
  );

  function stop() {
    if (streamRef.current) {
      gatheringRef.current?.abort();
      window.dayboard.ipc.cancelStream(streamRef.current);
      streamRef.current = null;
      setCli({ status: "idle", error: null });
    }
  }

  async function run(options: RunOptions) {
    stop();
    setOutput("");
    setUsage(null);
    setModel(null);
    const id = crypto.randomUUID();
    streamRef.current = id;
    const gathering = new AbortController();
    gatheringRef.current = gathering;
    setCli({ status: "loading", error: null });
    try {
      const prompt =
        typeof options.prompt === "string"
          ? options.prompt
          : await options.prompt(gathering.signal);
      if (streamRef.current !== id) return;
      await window.dayboard.ipc.stream<AIStreamChunk, { text: string; usage?: RequestUsage }>(
        "ai:run",
        {
          system: options.system,
          prompt,
          expectedProvider: options.expectedProvider,
          ...(options.memory ? { memory: true } : {}),
          ...(options.useMcp ? { useMcp: true } : {}),
        },
        (chunk) => {
          if (streamRef.current === id && chunk.type === "usage") setUsage(chunk.usage);
          if (streamRef.current === id && chunk.type === "meta") setModel(chunk.model);
          if (streamRef.current === id && chunk.type === "delta")
            setOutput((current) => current + chunk.text);
        },
        { cancellationId: id },
      );
      if (streamRef.current !== id) return;
      streamRef.current = null;
      setCli({ status: "ready", error: null });
    } catch (error) {
      if (streamRef.current !== id) return;
      streamRef.current = null;
      setCli({ status: "error", error: errorMessage(error) });
    }
  }

  function clear() {
    stop();
    setOutput("");
    setUsage(null);
    setModel(null);
    setCli({ status: "idle", error: null });
  }

  return {
    output,
    usage,
    model,
    run,
    stop,
    clear,
    isRunning: cli.status === "loading",
    isDone: cli.status === "ready" && output.length > 0,
    message: cli.error,
  };
}

/** Pull the first JSON object/array out of model output, tolerating code fences and stray prose. */
export { extractJSON } from "../../shared/json-extract";
