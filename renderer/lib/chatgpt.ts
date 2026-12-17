import { useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { ApiModelInfo } from "@main/shared-types";
import type { ChatGPTState } from "../../shared/chatgpt";
import { invoke } from "./ipc";

export const chatgptStateKey = ["chatgpt-state"] as const;

export function useChatGPTUpdates() {
  const client = useQueryClient();
  useEffect(
    () =>
      window.dayboard.ipc.onNotification("chatgpt:changed", () => {
        void client.invalidateQueries({ queryKey: chatgptStateKey });
        void client.resetQueries({ queryKey: ["chatgpt-models"] });
        void client.invalidateQueries({ queryKey: ["ai-availability"] });
      }),
    [client],
  );
}

export function useChatGPTState() {
  useChatGPTUpdates();
  return useQuery({
    queryKey: chatgptStateKey,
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
    enabled: enabled && state?.status === "connected" && state.sharing,
    staleTime: 5 * 60_000,
    retry: false,
  });
}
