import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { DayboardBridge } from "../shared/bridge-protocol";
import type { ChatGPTState } from "../shared/chatgpt";
import { launchDemo, launchEmptyProfile } from "./fixtures";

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

test("ChatGPT sign-in is visible before AI setup and status does not create credentials", async () => {
  const info = test.info();
  const empty = await launchEmptyProfile();
  try {
    const settings = await openAISettings(empty.app, empty.page);
    await expect(
      settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }),
    ).toBeEnabled();
    await expect(settings.getByText("Not signed in", { exact: true })).toBeVisible();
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

test("ChatGPT demo controls show the restriction and cannot open authentication", async () => {
  const demo = await launchDemo();
  try {
    const settings = await openAISettings(demo.app, demo.page);
    await expect(
      settings.getByText("ChatGPT sign-in is unavailable in demo mode.", { exact: true }),
    ).toBeVisible();
    await settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }).click();
    await expect(settings.getByText(/chatgpt:signIn:.*demo mode/)).toBeVisible();
    expect((await readdir(demo.profile)).filter((name) => /chatgpt/i.test(name))).toEqual([]);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("ChatGPT Settings renders sign-in, cancel, connected account and model persistence", async () => {
  const info = test.info();
  const empty = await launchEmptyProfile();
  try {
    // Replace only this disposable process's ChatGPT boundary. Never perform real OAuth,
    // provider requests, Keychain writes, or reads from personal integrations.
    await empty.app.evaluate(({ ipcMain }) => {
      type FixtureGlobal = typeof globalThis & {
        __chatgptUI: { state: ChatGPTState; tests: number };
      };
      const local = globalThis as FixtureGlobal;
      local.__chatgptUI = {
        state: { status: "disconnected", sharing: false, profiles: [] },
        tests: 0,
      };
      for (const channel of [
        "chatgpt:state",
        "chatgpt:signIn",
        "chatgpt:cancelSignIn",
        "chatgpt:models",
        "chatgpt:test",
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
        return { ok: true };
      });
    });
    const settings = await openAISettings(empty.app, empty.page);
    await settings.getByRole("button", { name: "Continue with ChatGPT", exact: true }).click();
    await expect(
      settings.getByText("Finish signing in in your browser.", { exact: true }),
    ).toBeVisible();
    await settings.getByRole("button", { name: "Cancel sign-in", exact: true }).click();
    await expect(settings.getByText("Not signed in", { exact: true })).toBeVisible();
    await empty.app.evaluate(({ BrowserWindow }) => {
      const local = globalThis as typeof globalThis & { __chatgptUI: { state: ChatGPTState } };
      local.__chatgptUI.state = {
        status: "connected",
        sharing: true,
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
    await expect(settings.getByText("tester@example.test", { exact: true })).toBeVisible();
    await expect(settings.getByText("Using ChatGPT plan", { exact: true })).toBeVisible();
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
    expect((await readdir(empty.profile)).filter((name) => /chatgpt/i.test(name))).toEqual([]);
    expect(empty.errors).toEqual([]);
  } finally {
    await empty.close();
  }
});
