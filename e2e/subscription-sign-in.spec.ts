import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { AppSettings } from "../main/shared-types";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { createEmptyProfile, launchDemo, launchEmptyProfile } from "./fixtures";

type CodexState = "missing" | "not-logged-in" | "other-login" | "failed" | "signed-in";
type SignInState = {
  codexStatus: CodexState;
  signIns: string[];
  cancels: string[];
  opened: string[];
  codexChecks: boolean[];
  statusProviders: string[];
  modelReads: number;
  availabilityChecks: number;
};
type MainGlobal = typeof globalThis & { __signInState: SignInState };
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

/** Stands in for the CLIs and link opener without launching a process or browser. */
async function standInClis(app: ElectronApplication, codexStatus: CodexState = "not-logged-in") {
  await app.evaluate(({ BrowserWindow, ipcMain }, initialStatus) => {
    const state: SignInState = {
      codexStatus: initialStatus,
      signIns: [],
      cancels: [],
      opened: [],
      codexChecks: [],
      statusProviders: [],
      modelReads: 0,
      availabilityChecks: 0,
    };
    (globalThis as MainGlobal).__signInState = state;
    for (const channel of [
      "ai:providerStatus",
      "ai:cliSignIn",
      "ai:cliSignInCancel",
      "ai:availability",
      "ai:codexModels",
      "app:openExternal",
    ])
      ipcMain.removeHandler(channel);
    ipcMain.handle(
      "ai:providerStatus",
      (_event, payload: { provider: string; verify?: boolean; recheck?: boolean }) => {
        state.statusProviders.push(payload.provider);
        if (payload.provider === "claude")
          return { ok: true, version: "2.1.0", signedIn: true, account: "you@example.com" };
        if (payload.provider === "codex") {
          state.codexChecks.push(payload.verify === true);
          const messages = {
            missing: "Codex CLI isn't installed.",
            "not-logged-in": "Codex isn't signed in.",
            "other-login": "Codex is signed in with an API key.",
            failed: "Couldn't check the Codex login.",
          };
          const status =
            state.codexStatus === "signed-in"
              ? { ok: true, version: "codex-cli 0.172.0", signedIn: true }
              : { ok: false, reason: state.codexStatus, message: messages[state.codexStatus] };
          if (payload.recheck) {
            for (const window of BrowserWindow.getAllWindows())
              window.webContents.send("dayboard:notification", {
                channel: "ai:codexStatusChecked",
                params: status,
              });
          }
          return status;
        }
        if (payload.provider === "gemini") return { ok: true, version: "1.5.19", signedIn: null };
        return { ok: false, reason: "missing", message: "Grok Build CLI isn't installed." };
      },
    );
    ipcMain.handle("ai:cliSignIn", (_event, payload: { provider: string }) => {
      state.signIns.push(payload.provider);
      return { kind: "browser", url: "https://auth.example.com/sign-in" };
    });
    ipcMain.handle("ai:cliSignInCancel", (_event, payload: { provider: string }) => {
      state.cancels.push(payload.provider);
    });
    ipcMain.handle("ai:availability", () => {
      state.availabilityChecks++;
      return { codex: state.codexStatus === "signed-in" };
    });
    ipcMain.handle("ai:codexModels", () => {
      state.modelReads++;
      return [];
    });
    ipcMain.handle("app:openExternal", (_event, payload: { url: string }) => {
      state.opened.push(payload.url);
    });
  }, codexStatus);
}

function signInState(app: ElectronApplication) {
  return app.evaluate(() => (globalThis as MainGlobal).__signInState);
}

async function setCodexStatus(app: ElectronApplication, status: CodexState, finished = false) {
  await app.evaluate(
    ({ BrowserWindow }, next) => {
      (globalThis as MainGlobal).__signInState.codexStatus = next.status;
      if (next.finished) {
        for (const window of BrowserWindow.getAllWindows())
          window.webContents.send("dayboard:notification", {
            channel: "ai:cliSignInFinished",
            params: { provider: "codex", ok: true },
          });
      }
    },
    { status, finished },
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
    await setCodexStatus(demo.app, "signed-in", true);
    await expect(ai.getByText("Finish in your browser…")).toHaveCount(0);
    await expect(ai.getByRole("button", { name: "Sign in with ChatGPT" })).toHaveCount(0);
    await expect(ai.getByText("Signed in", { exact: true })).toHaveCount(2);
    await expect(ai.getByText("Signed in to ChatGPT")).toBeVisible();
    expect((await signInState(demo.app)).codexChecks).not.toContain(true);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Settings offers setup and local rechecks without changing the default provider", async () => {
  const demo = await launchDemo();
  try {
    await standInClis(demo.app, "missing");
    const ai = await openSettings(demo.app, demo.page, "AI");
    const readAI = () =>
      ai.evaluate(
        async () =>
          (await (globalThis as AppGlobal).dayboard.ipc.invoke<AppSettings>("settings:get")).ai,
      );
    const before = await readAI();
    const check = ai.getByRole("button", { name: "Check again", exact: true });
    const signIn = ai.getByRole("button", { name: "Sign in with ChatGPT" });

    await expect(ai.getByText("ChatGPT via Codex", { exact: true })).toBeVisible();
    await expect(ai.getByText("OpenAI API", { exact: true }).first()).toBeVisible();
    await expect(ai.getByText("Codex CLI isn't installed.")).toBeVisible();
    await expect(signIn).toHaveCount(0);
    await ai.getByRole("button", { name: "Codex setup guide" }).click();
    expect((await signInState(demo.app)).opened).toEqual([
      "https://learn.chatgpt.com/docs/codex/cli",
    ]);

    await setCodexStatus(demo.app, "other-login");
    await check.click();
    await expect(ai.getByText("Codex is signed in with an API key.")).toBeVisible();
    await expect(signIn).toHaveCount(0);

    await setCodexStatus(demo.app, "failed");
    await check.click();
    await expect(ai.getByText("Couldn't check the Codex login.")).toBeVisible();
    await expect(signIn).toHaveCount(0);

    await setCodexStatus(demo.app, "not-logged-in");
    await check.click();
    await expect(signIn).toBeVisible();

    await setCodexStatus(demo.app, "signed-in");
    await check.click();
    await expect(ai.getByText("Signed in", { exact: true })).toHaveCount(2);
    expect((await signInState(demo.app)).modelReads).toBe(0);
    expect((await signInState(demo.app)).signIns).toEqual([]);
    expect((await signInState(demo.app)).codexChecks).not.toContain(true);
    expect(await readAI()).toEqual(before);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("a disabled Codex default can be changed without enabling AI", async () => {
  const profile = await createEmptyProfile();
  const file = path.join(profile, "settings.json");
  const seed = JSON.parse(await readFile(file, "utf8"));
  await writeFile(
    file,
    JSON.stringify({ ...seed, ai: { enabled: false, providerChosen: true, provider: "codex" } }),
  );
  const isolated = await launchEmptyProfile(profile);
  try {
    await standInClis(isolated.app, "other-login");
    const ai = await openSettings(isolated.app, isolated.page, "General");
    const preferences = () =>
      ai.evaluate(
        async () =>
          (await (globalThis as AppGlobal).dayboard.ipc.invoke<AppSettings>("settings:get")).ai,
      );
    const before = await preferences();
    const search = ai.getByRole("searchbox", { name: "Search settings" });
    await search.fill("ChatGPT");
    await search.press("Enter");
    await expect(ai.locator("#settings-search-codex-setup")).toBeFocused();
    // Reply language is hidden while AI is off, so a query only it matches finds nothing.
    await search.fill("Dutch");
    await expect(ai.getByText("No settings found", { exact: true })).toBeVisible();
    await search.press("Escape");
    expect(await preferences()).toEqual(before);
    const enable = ai.getByRole("switch", { name: "Enable AI" });
    await expect(ai.getByText("Codex is signed in with an API key.")).toBeVisible();
    await expect(enable).toBeDisabled();
    await expect(enable).not.toBeChecked();
    expect((await signInState(isolated.app)).statusProviders).toEqual(["codex"]);

    // A search for the picker opens it while it is collapsed, and lands on it.
    await search.fill("OpenAI API");
    await search.press("Enter");
    await expect(ai.locator("#settings-search-provider")).toBeFocused();
    await ai.getByRole("radio", { name: /OpenAI API/ }).click();
    await expect(enable).toBeEnabled();
    await expect(enable).not.toBeChecked();
    await expect(ai.getByTestId("ai-disclosure")).toHaveCount(0);
    await expect
      .poll(() =>
        ai.evaluate(() =>
          (globalThis as AppGlobal).dayboard.ipc.invoke<AppSettings>("settings:get"),
        ),
      )
      .toMatchObject({ ai: { provider: "openai", providerChosen: true, enabled: false } });
    expect((await signInState(isolated.app)).signIns).toEqual([]);
    expect(isolated.errors).toEqual([]);
  } finally {
    await isolated.close();
  }
});

test("finishing browser sign-in on another Settings tab clears the pending state", async () => {
  const demo = await launchDemo();
  try {
    await standInClis(demo.app);
    const settings = await openSettings(demo.app, demo.page, "AI");
    await settings.getByRole("button", { name: "Sign in with ChatGPT" }).click();
    await expect(settings.getByText("Finish in your browser…")).toBeVisible();
    await settings.getByRole("tab", { name: "General", exact: true }).click();
    await expect(settings.getByText("Finish in your browser…")).toHaveCount(0);
    await setCodexStatus(demo.app, "signed-in", true);
    await settings.getByRole("tab", { name: "AI", exact: true }).click();
    await expect(settings.getByText("Signed in", { exact: true })).toHaveCount(2);
    await expect(settings.getByText("Finish in your browser…")).toHaveCount(0);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
