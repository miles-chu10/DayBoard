import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  BridgeChannel,
  type DayboardBridge,
  type StreamStartRequest,
} from "../shared/bridge-protocol";
import type { ChatGPTState } from "../shared/chatgpt";
import { createEmptyProfile, launchDemo, launchEmptyProfile } from "./fixtures";

const preview = process.env.DAYBOARD_CHATGPT_PREVIEW === "1";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

async function openAISettings(app: ElectronApplication, page: Page) {
  await page.evaluate(() =>
    (globalThis as AppGlobal).dayboard.ipc.invoke("window:openSettings", { tab: "ai" }),
  );
  await expect
    .poll(() => app.windows().find((page) => /settings-window/.test(page.url())))
    .toBeTruthy();
  const settings = app.windows().find((page) => /settings-window/.test(page.url()))!;
  await expect(settings.getByRole("tab", { name: "AI", exact: true })).toHaveAttribute(
    "aria-selected",
    "true",
  );
  return settings;
}

test("non-preview builds hide ChatGPT plan setup", async () => {
  test.skip(preview, "The private build enables ChatGPT setup.");
  const empty = await launchEmptyProfile();
  try {
    const settings = await openAISettings(empty.app, empty.page);
    await expect(settings.getByText("Use your ChatGPT plan", { exact: true })).toHaveCount(0);
    await expect(
      settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }),
    ).toHaveCount(0);
    expect(
      (await readdir(empty.profile)).filter((name) => /^chatgpt-auth\.bin$/.test(name)),
    ).toEqual([]);
  } finally {
    await empty.close();
  }
});

test("ChatGPT sign-in is visible before AI setup and status does not create credentials", async () => {
  test.skip(!preview, "Requires the private ChatGPT preview build.");
  const info = test.info();
  const empty = await launchEmptyProfile();
  try {
    const settings = await openAISettings(empty.app, empty.page);
    await expect(
      settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }),
    ).toBeEnabled();
    await expect(settings.getByText("ChatGPT account disconnected", { exact: true })).toBeVisible();
    expect(
      await settings.evaluate(() => (globalThis as AppGlobal).dayboard.ipc.invoke("chatgpt:state")),
    ).toMatchObject({ status: "disconnected", sharing: false, profiles: [] });
    expect((await readdir(empty.profile)).filter((name) => /chatgpt/i.test(name))).toEqual([]);
    await settings.screenshot({ path: info.outputPath("chatgpt-settings-disconnected.png") });
    expect(empty.errors).toEqual([]);
  } finally {
    await empty.close();
  }
});

test("ChatGPT preview hides demo controls and rejects demo authentication", async () => {
  test.skip(!preview, "Requires the private ChatGPT preview build.");
  const demo = await launchDemo();
  try {
    const settings = await openAISettings(demo.app, demo.page);
    await expect(
      settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }),
    ).toHaveCount(0);
    await expect(
      settings.evaluate(() => (globalThis as AppGlobal).dayboard.ipc.invoke("chatgpt:signIn", {})),
    ).rejects.toThrow(/demo mode/i);
    expect((await readdir(demo.profile)).filter((name) => /chatgpt/i.test(name))).toEqual([]);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("ChatGPT Settings renders sign-in, cancel, connected account and model persistence", async () => {
  test.skip(!preview, "Requires the private ChatGPT preview build.");
  const info = test.info();
  const empty = await launchEmptyProfile();
  try {
    // Replace only this disposable process's ChatGPT boundary. Never perform real OAuth,
    // provider requests, Keychain writes, or reads from personal integrations.
    await empty.app.evaluate(({ ipcMain }) => {
      type FixtureGlobal = typeof globalThis & {
        __chatgptUI: { state: ChatGPTState; tests: number; usage: number };
      };
      const local = globalThis as FixtureGlobal;
      local.__chatgptUI = {
        state: { status: "disconnected", sharing: false, profiles: [] },
        tests: 0,
        usage: 0,
      };
      for (const channel of [
        "chatgpt:state",
        "chatgpt:signIn",
        "chatgpt:cancelSignIn",
        "chatgpt:models",
        "chatgpt:test",
        "chatgpt:manageUsage",
      ])
        ipcMain.removeHandler(channel);
      ipcMain.handle("chatgpt:state", () => local.__chatgptUI.state);
      ipcMain.handle(
        "chatgpt:signIn",
        () => (local.__chatgptUI.state = { status: "connecting", sharing: false, profiles: [] }),
      );
      ipcMain.handle(
        "chatgpt:cancelSignIn",
        () => (local.__chatgptUI.state = { status: "disconnected", sharing: false, profiles: [] }),
      );
      ipcMain.handle("chatgpt:models", () => [
        { id: "fixture-model", name: "Fixture ChatGPT model" },
      ]);
      ipcMain.handle("chatgpt:test", () => {
        local.__chatgptUI.tests += 1;
        if (local.__chatgptUI.tests > 1)
          throw new Error(
            "ChatGPT plan sharing has reached a usage limit. Review ChatGPT Settings → Usage.",
          );
        return { ok: true };
      });
      ipcMain.handle("chatgpt:manageUsage", () => {
        local.__chatgptUI.usage += 1;
      });
    });
    const settings = await openAISettings(empty.app, empty.page);
    await settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }).click();
    await expect(
      settings.getByText("Finish signing in in your browser.", { exact: true }),
    ).toBeVisible();
    await settings.getByRole("button", { name: "Cancel sign-in", exact: true }).click();
    await expect(settings.getByText("ChatGPT account disconnected", { exact: true })).toBeVisible();
    await empty.app.evaluate(({ BrowserWindow }) => {
      const local = globalThis as typeof globalThis & { __chatgptUI: { state: ChatGPTState } };
      local.__chatgptUI.state = {
        status: "connected",
        sharing: true,
        canDisconnect: true,
        sessionRevision: 0,
        activeProfileId: "fixture-profile",
        profiles: [
          {
            id: "fixture-profile",
            label: "Test account",
            email: "tester@example.test",
            connected: true,
          },
        ],
      };
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("dayboard:notification", {
          channel: "chatgpt:changed",
          params: {},
        });
    });
    const welcome = settings.getByRole("dialog", { name: "Your ChatGPT plan is connected" });
    await expect(welcome).toBeVisible();
    await welcome.getByRole("button", { name: "Got it" }).click();
    await expect(welcome).toHaveCount(0);
    await expect(settings.getByText("tester@example.test", { exact: true })).toBeVisible();
    await expect(settings.getByText("Using ChatGPT plan", { exact: true })).toHaveCount(0);
    await expect(settings.getByRole("switch", { name: "Enable AI" })).not.toBeChecked();
    await settings.getByRole("combobox", { name: "ChatGPT plan model" }).click();
    await settings.getByRole("option", { name: "Fixture ChatGPT model", exact: true }).click();
    await expect
      .poll(
        async () =>
          JSON.parse(await readFile(path.join(empty.profile, "settings.json"), "utf8")).ai
            .chatgptModel,
      )
      .toBe("fixture-model");
    await settings.getByRole("button", { name: "Test ChatGPT", exact: true }).click();
    await expect(
      settings.getByText("ChatGPT completed a test response using your plan", { exact: true }),
    ).toBeVisible();
    await settings.screenshot({ path: info.outputPath("chatgpt-settings-connected-fixture.png") });
    await settings.getByRole("button", { name: "Test ChatGPT", exact: true }).click();
    const limit = settings.getByRole("alert", { name: "ChatGPT usage limit reached" });
    await expect(limit).toBeVisible();
    await limit.getByRole("link", { name: "Manage usage" }).click();
    expect(
      await empty.app.evaluate(
        () =>
          (globalThis as typeof globalThis & { __chatgptUI: { usage: number } }).__chatgptUI.usage,
      ),
    ).toBe(1);

    // An account change in another window must clear this session's usage limit.
    await empty.app.evaluate(({ BrowserWindow }) => {
      const local = globalThis as typeof globalThis & { __chatgptUI: { state: ChatGPTState } };
      local.__chatgptUI.state.sessionRevision = 1;
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("dayboard:notification", {
          channel: "chatgpt:changed",
          params: {},
        });
    });
    await expect(limit).toHaveCount(0);
    await settings.reload();
    await settings.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(settings.getByText("tester@example.test", { exact: true })).toBeVisible();
    await expect(welcome).toHaveCount(0);
    await empty.app.evaluate(({ BrowserWindow }) => {
      const local = globalThis as typeof globalThis & { __chatgptUI: { state: ChatGPTState } };
      local.__chatgptUI.state.status = "reauth-required";
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("dayboard:notification", {
          channel: "chatgpt:changed",
          params: {},
        });
    });
    await expect(settings.getByText("ChatGPT sign-in required", { exact: true })).toBeVisible();
    await expect(settings.getByRole("button", { name: "Sign out", exact: true })).toBeEnabled();
    expect((await readdir(empty.profile)).filter((name) => /chatgpt/i.test(name))).toEqual([]);
    expect(empty.errors).toEqual([]);
  } finally {
    await empty.close();
  }
});

test("ChatGPT Assistant shows plan usage and a Manage usage action after a partial stream fails", async () => {
  test.skip(!preview, "Requires the private ChatGPT preview build.");
  const profile = await createEmptyProfile();
  const settingsFile = path.join(profile, "settings.json");
  const settings = JSON.parse(await readFile(settingsFile, "utf8"));
  await writeFile(
    settingsFile,
    JSON.stringify({
      ...settings,
      general: { onboarded: true },
      ai: {
        enabled: true,
        providerChosen: true,
        provider: "chatgpt",
        features: { assistant: true },
      },
    }),
  );
  const empty = await launchEmptyProfile(profile);
  try {
    await empty.app.evaluate(({ BrowserWindow }, channels) => {
      const main = BrowserWindow.getAllWindows().find(({ webContents }) =>
        webContents.getURL().includes("main-window.html"),
      );
      if (!main) throw new Error("The main window is missing");
      const ipc = main.webContents.ipc;
      ipc.handle("ai:availability", () => ({ chatgpt: true }));
      ipc.handle("chatgpt:state", (): ChatGPTState => ({
        status: "connected",
        sharing: true,
        activeProfileId: "fixture-profile",
        sessionRevision: 0,
        profiles: [{ id: "fixture-profile", label: "Fixture", connected: true }],
      }));
      ipc.handle("chatgpt:models", () => [{ id: "fixture-model", name: "Fixture ChatGPT model" }]);
      ipc.handleOnce(channels.streamStart, (event, request: StreamStartRequest) => {
        if (request.channel !== "ai:assistant") throw new Error("Unexpected stream channel");
        Object.assign(globalThis, { chatgptAssistantRequest: request });
        event.sender.send(channels.streamChunk, {
          id: request.id,
          chunk: { type: "delta", text: "Partial fixture reply" },
        });
        event.sender.send(channels.streamChunk, { id: request.id, end: true });
        throw new Error(
          "ChatGPT plan sharing has reached a usage limit. Review ChatGPT Settings → Usage.",
        );
      });
    }, BridgeChannel);
    const assistant = empty.page
      .getByRole("button")
      .filter({
        has: empty.page.getByText("Assistant", { exact: true }),
      })
      .first();
    await assistant.click();
    await expect(assistant).toHaveAttribute("aria-current", "page");
    await expect(empty.page.getByText("Using ChatGPT plan", { exact: true })).toBeVisible();
    await expect(empty.page.getByRole("link", { name: "Manage usage" })).toBeVisible();

    await empty.page.getByRole("textbox", { name: /^Message / }).fill("Fixture prompt");
    await empty.page.getByRole("button", { name: "Send", exact: true }).click();
    const reply = empty.page.locator('[data-from="assistant"]');
    await expect(reply.getByText("Partial fixture reply", { exact: true })).toBeVisible();
    const limit = reply.getByRole("alert", { name: "ChatGPT usage limit reached" });
    await expect(limit.getByRole("link", { name: "Manage usage" })).toBeVisible();
    const request = await empty.app.evaluate(
      () =>
        (globalThis as typeof globalThis & { chatgptAssistantRequest: StreamStartRequest })
          .chatgptAssistantRequest,
    );
    expect(request.args).toMatchObject({
      expectedProvider: "chatgpt",
      expectedChatGPTSession: 0,
    });
    expect((await readdir(empty.profile)).filter((name) => /chatgpt/i.test(name))).toEqual([]);
    expect(empty.errors).toEqual([]);
  } finally {
    await empty.close();
  }
});
