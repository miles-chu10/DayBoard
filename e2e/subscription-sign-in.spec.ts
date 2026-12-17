import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { launchDemo } from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

async function openSettings(app: ElectronApplication, page: Page, tab: string) {
  await page.evaluate(() => (globalThis as AppGlobal).dayboard.ipc.invoke("window:openSettings"));
  await expect
    .poll(() => app.windows().find((window) => /settings-window/.test(window.url())))
    .not.toBeUndefined();
  const settings = app.windows().find((window) => /settings-window/.test(window.url()))!;
  await settings.waitForLoadState("domcontentloaded");
  await settings.getByRole("tab", { name: tab, exact: true }).click();
  return settings;
}

/**
 * Stands in for the four command-line tools, so no real sign-in runs and no browser opens:
 * Claude is signed in, ChatGPT is signed out until its sign-in finishes, Antigravity can't say,
 * and Grok isn't installed.
 */
async function standInClis(app: ElectronApplication) {
  await app.evaluate(({ ipcMain }) => {
    const state = { codexSignedIn: false, signIns: [] as string[], cancels: [] as string[] };
    (globalThis as unknown as { __signInState: typeof state }).__signInState = state;
    for (const channel of ["ai:providerStatus", "ai:cliSignIn", "ai:cliSignInCancel"])
      ipcMain.removeHandler(channel);
    ipcMain.handle("ai:providerStatus", (_event, payload: { provider: string }) => {
      if (payload.provider === "claude")
        return { ok: true, version: "2.1.0", signedIn: true, account: "you@example.com" };
      if (payload.provider === "codex")
        return state.codexSignedIn
          ? { ok: true, version: "codex-cli 0.172.0", signedIn: true }
          : { ok: false, reason: "not-logged-in", message: "Codex isn't signed in." };
      if (payload.provider === "gemini") return { ok: true, version: "1.5.19", signedIn: null };
      return { ok: false, reason: "missing", message: "Grok Build CLI isn't installed." };
    });
    ipcMain.handle("ai:cliSignIn", (_event, payload: { provider: string }) => {
      state.signIns.push(payload.provider);
      return { kind: "browser", url: "https://auth.example.com/sign-in" };
    });
    ipcMain.handle("ai:cliSignInCancel", (_event, payload: { provider: string }) => {
      state.cancels.push(payload.provider);
    });
  });
}

function signInState(app: ElectronApplication) {
  return app.evaluate(
    () =>
      (globalThis as unknown as { __signInState: { signIns: string[]; cancels: string[] } })
        .__signInState,
  );
}

test("Settings › AI lists subscription accounts once, with browser sign-in", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    await standInClis(demo.app);
    const ai = await openSettings(demo.app, demo.page, "AI");

    // One subscription list, inside the provider choice; no second section repeats it.
    await expect(ai.getByText("Subscription accounts", { exact: true })).toHaveCount(1);
    await expect(ai.getByText(/sign in once in Terminal/)).toHaveCount(0);
    await expect(ai.getByText(/opens your browser/)).toBeVisible();

    await expect(ai.getByText("Signed in as you@example.com", { exact: false })).toBeVisible();
    await expect(ai.getByText("Signed in", { exact: true })).toBeVisible();
    const subscriptions = ai.getByRole("group", { name: "Subscription accounts" });
    await expect(subscriptions.getByText("Not signed in", { exact: true })).toBeVisible();
    await expect(ai.getByText("Not installed", { exact: true })).toBeVisible();
    await expect(ai.getByText("Grok Build CLI isn't installed.")).toBeVisible();

    const chatgpt = ai.getByRole("button", { name: "Sign in with ChatGPT" });
    await expect(chatgpt).toBeVisible();
    // Antigravity can't report its sign-in, so it offers both.
    await expect(ai.getByRole("button", { name: "Sign in", exact: true })).toHaveCount(1);
    await expect(ai.getByRole("button", { name: "Test", exact: true })).toHaveCount(2);
    await ai.screenshot({ path: testInfo.outputPath("settings-ai-subscriptions.png") });

    // Cancelling a sign-in that waits on the browser stops it.
    await chatgpt.click();
    await expect(ai.getByText("Finish in your browser…")).toBeVisible();
    await expect(ai.getByRole("button", { name: "Open page" })).toBeVisible();
    await ai.screenshot({ path: testInfo.outputPath("settings-ai-waiting.png") });
    await ai.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(ai.getByText("Finish in your browser…")).toHaveCount(0);
    expect(await signInState(demo.app)).toMatchObject({ signIns: ["codex"], cancels: ["codex"] });

    // When the CLI reports the browser came back, the row shows it signed in.
    await chatgpt.click();
    await expect(ai.getByText("Finish in your browser…")).toBeVisible();
    await demo.app.evaluate(({ BrowserWindow }) => {
      (
        globalThis as unknown as { __signInState: { codexSignedIn: boolean } }
      ).__signInState.codexSignedIn = true;
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("dayboard:notification", {
          channel: "ai:cliSignInFinished",
          params: { provider: "codex", ok: true },
        });
    });
    await expect(ai.getByText("Finish in your browser…")).toHaveCount(0);
    await expect(ai.getByRole("button", { name: "Sign in with ChatGPT" })).toHaveCount(0);
    await expect(ai.getByText("Signed in", { exact: true })).toHaveCount(2);
    await expect(ai.getByText("Signed in to ChatGPT")).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
