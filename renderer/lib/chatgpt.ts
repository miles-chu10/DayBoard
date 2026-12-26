import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiModelInfo } from "@main/shared-types";
import { chatGPTPreviewBuild, type ChatGPTState } from "../../shared/chatgpt";
import { toast } from "@renderer/ui";
import { isRendererDemoMode } from "./demo";
import { errorMessage, invoke } from "./ipc";

export const chatgptStateKey = ["chatgpt-state"] as const;

export function chatGPTPreviewAvailable() {
  return chatGPTPreviewBuild && !isRendererDemoMode();
}

export function useChatGPTUpdates() {
  const enabled = chatGPTPreviewAvailable();
  const client = useQueryClient();
  useEffect(
    () =>
      enabled
        ? window.dayboard.ipc.onNotification("chatgpt:changed", () => {
            void client.invalidateQueries({ queryKey: chatgptStateKey });
            void client.resetQueries({ queryKey: ["chatgpt-models"] });
            void client.invalidateQueries({ queryKey: ["ai-availability"] });
          })
        : undefined,
    [client, enabled],
  );
}

export function useChatGPTState() {
  const enabled = chatGPTPreviewAvailable();
  useChatGPTUpdates();
  return useQuery({
    queryKey: chatgptStateKey,
    enabled,
    queryFn: () => invoke<ChatGPTState>("chatgpt:state"),
    staleTime: 15_000,
    refetchInterval: (query) => (query.state.data?.status === "connecting" ? 1_000 : false),
  });
}

export function useChatGPTModels(enabled = true) {
  const state = useChatGPTState().data;
  return useQuery({
    queryKey: ["chatgpt-models", state?.activeProfileId],
    queryFn: () => invoke<ApiModelInfo[]>("chatgpt:models"),
    enabled: chatGPTPreviewAvailable() && enabled && state?.status === "connected" && state.sharing,
    staleTime: 5 * 60_000,
    retry: false,
  });
}

export function useChatGPTAccountChange() {
  const client = useQueryClient();
  return useMutation({
    mutationFn: ({ channel, payload }: { channel: string; payload?: unknown }) =>
      invoke<ChatGPTState>(channel, payload),
    onSuccess: (next) => {
      client.setQueryData(chatgptStateKey, next);
      void client.resetQueries({ queryKey: ["chatgpt-models"] });
      void client.invalidateQueries({ queryKey: ["ai-availability"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
}
