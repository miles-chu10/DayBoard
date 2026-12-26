import type { ChatGPTState } from "../../shared/chatgpt";

export function usesChatGPTPlan(
  provider: string,
  available: boolean,
  state: ChatGPTState | undefined,
): boolean {
  return provider === "chatgpt" && available && state?.status === "connected" && state.sharing;
}

export function planWelcomeProfile(
  state: ChatGPTState | undefined,
  wasAcknowledged: (id: string) => boolean,
): string | undefined {
  const id = state?.activeProfileId;
  return id && usesChatGPTPlan("chatgpt", true, state) && !wasAcknowledged(id) ? id : undefined;
}

// Electron stream and invoke errors carry the provider's bounded message.
export function isChatGPTUsageLimit(provider: string, message: string | null): boolean {
  return (
    provider === "chatgpt" &&
    (message?.startsWith("ChatGPT plan sharing has reached a usage limit.") ?? false)
  );
}
