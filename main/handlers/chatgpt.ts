import { ipcMain, shell } from "../platform/index.js";
import { chatGPTPreviewBuild, type ChatGPTState } from "../../shared/chatgpt.js";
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
import { listChatGPTModels, runChatGPTCompletion } from "../services/ai/chatgpt-provider.js";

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

function assertChatGPTAvailable(channel: string) {
  if (!chatGPTPreviewBuild) throw new Error("ChatGPT sign-in is unavailable in this build.");
  assertNotDemo(channel);
}

export function registerChatGPTHandlers(): void {
  subscribeChatGPT(() => ipcMain.broadcast("chatgpt:changed", {}));
  ipcMain.handle("chatgpt:state", (): Promise<ChatGPTState> | ChatGPTState =>
    !chatGPTPreviewBuild || isDemoMode()
      ? {
          status: "disconnected",
          sharing: false,
          profiles: [],
          error: chatGPTPreviewBuild
            ? "ChatGPT sign-in is unavailable in demo mode."
            : "ChatGPT sign-in is unavailable in this build.",
        }
      : getChatGPTState(),
  );
  ipcMain.handle("chatgpt:signIn", (_event, payload: unknown) => {
    assertChatGPTAvailable("chatgpt:signIn");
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
    assertChatGPTAvailable("chatgpt:cancelSignIn");
    return cancelChatGPTSignIn();
  });
  ipcMain.handle("chatgpt:selectProfile", (_event, payload: unknown) => {
    assertChatGPTAvailable("chatgpt:selectProfile");
    return selectChatGPTProfile(profileId(object(payload).id));
  });
  ipcMain.handle("chatgpt:disconnect", () => {
    assertChatGPTAvailable("chatgpt:disconnect");
    return disconnectChatGPT();
  });
  ipcMain.handle("chatgpt:models", () =>
    !chatGPTPreviewBuild || isDemoMode() ? [] : listChatGPTModels(),
  );
  ipcMain.handle("chatgpt:manageUsage", () => {
    assertChatGPTAvailable("chatgpt:manageUsage");
    return shell.openExternal("https://chatgpt.com/settings/usage");
  });
  ipcMain.handle("chatgpt:test", async () => {
    assertChatGPTAvailable("chatgpt:test");
    const signal = captureChatGPTSession(AbortSignal.timeout(60_000));
    const settings = await getSettings();
    const result = await runChatGPTCompletion({
      model: settings.ai.chatgptModel,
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
