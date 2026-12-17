import { ipcMain, shell } from "../platform/index.js";
import type { ChatGPTState } from "../../shared/chatgpt.js";
import { assertNotDemo, isDemoMode } from "../services/demo-data.js";
import { getSettings } from "../services/settings-store.js";
import {
  cancelChatGPTSignIn,
  captureChatGPTSession,
  disconnectChatGPT,
  getChatGPTState,
  selectChatGPTProfile,
  startChatGPTSignIn,
  subscribeChatGPT,
} from "../services/ai/chatgpt-auth.js";
import {
  listChatGPTModels,
  resolveChatGPTModel,
  runChatGPTCompletion,
} from "../services/ai/chatgpt-provider.js";

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid ChatGPT request.");
  return value as Record<string, unknown>;
}

function profileId(value: unknown): string {
  if (typeof value !== "string" || !value || value.length > 160)
    throw new Error("Choose a saved ChatGPT account.");
  return value;
}

export function registerChatGPTHandlers(): void {
  subscribeChatGPT(() => ipcMain.broadcast("chatgpt:changed", {}));
  ipcMain.handle("chatgpt:state", (): Promise<ChatGPTState> | ChatGPTState =>
    isDemoMode()
      ? {
          status: "disconnected",
          sharing: false,
          profiles: [],
          error: "ChatGPT sign-in is unavailable in demo mode.",
        }
      : getChatGPTState(),
  );
  ipcMain.handle("chatgpt:signIn", (_event, payload: unknown) => {
    assertNotDemo("chatgpt:signIn");
    const input = object(payload);
    if (input.newAccount !== undefined && typeof input.newAccount !== "boolean")
      throw new Error("Invalid ChatGPT account choice.");
    if (input.newAccount && input.profileId !== undefined)
      throw new Error("Choose a new or saved account.");
    return startChatGPTSignIn({
      ...(input.profileId !== undefined ? { profileId: profileId(input.profileId) } : {}),
      ...(input.newAccount !== undefined ? { newAccount: input.newAccount as boolean } : {}),
    });
  });
  ipcMain.handle("chatgpt:cancelSignIn", () => {
    assertNotDemo("chatgpt:cancelSignIn");
    return cancelChatGPTSignIn();
  });
  ipcMain.handle("chatgpt:selectProfile", (_event, payload: unknown) => {
    assertNotDemo("chatgpt:selectProfile");
    return selectChatGPTProfile(profileId(object(payload).id));
  });
  ipcMain.handle("chatgpt:disconnect", () => {
    assertNotDemo("chatgpt:disconnect");
    return disconnectChatGPT();
  });
  ipcMain.handle("chatgpt:models", () => (isDemoMode() ? [] : listChatGPTModels()));
  ipcMain.handle("chatgpt:manageUsage", () => {
    assertNotDemo("chatgpt:manageUsage");
    return shell.openExternal("https://chatgpt.com/settings/usage");
  });
  ipcMain.handle("chatgpt:test", async () => {
    assertNotDemo("chatgpt:test");
    const signal = captureChatGPTSession(AbortSignal.timeout(60_000));
    const settings = await getSettings();
    const result = await runChatGPTCompletion({
      model: await resolveChatGPTModel(settings.ai.chatgptModel, signal),
      system: "Reply with exactly OK.",
      messages: [{ role: "user", content: "Test connection." }],
      mcpServers: [],
      signal,
      onDelta: () => undefined,
    });
    if (!result.text.trim())
      throw new Error("ChatGPT completed without a text response. Try again.");
    return { ok: true };
  });
}
