import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DayboardBridge } from "../shared/bridge-protocol";
import {
  createEmptyProfile,
  createTestProfile,
  launchDemo,
  launchEmptyProfile,
  waitForWindowReady,
} from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

/**
 * An empty profile as a new install would have it: the welcome still to show, and the setup
 * steps on Home until they're done or hidden.
 */
async function createNewInstallProfile(): Promise<string> {
  const profile = await createEmptyProfile();
  const file = path.join(profile, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8"));
  await writeFile(
    file,
    JSON.stringify({ ...settings, general: { onboarded: false, setupChecklist: true } }),
  );
  return profile;
}

/** How far the welcome's current step runs past its pane; 0 when it all shows without scrolling. */
function stepOverflow(page: Page) {
  return page
    .locator(".onboarding-step")
    .evaluate((step) => step.parentElement!.scrollHeight - step.parentElement!.clientHeight);
}

function onboarded(page: Page) {
  return page.evaluate(async () => {
    const settings = await (globalThis as AppGlobal).dayboard.ipc.invoke<{
      general: { onboarded: boolean };
    }>("settings:get");
    return settings.general.onboarded;
  });
}

async function useTheme(app: ElectronApplication, page: Page, theme: "light" | "dark") {
  await app.evaluate(({ nativeTheme }, scheme) => (nativeTheme.themeSource = scheme), theme);
  await page.emulateMedia({ colorScheme: theme });
  await app.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].setContentSize(1200, 800),
  );
}

/**
 * What a fresh Mac with Claude Code installed and signed in reports, so every run sees the same steps: test
 * builds carry no license service (a release build starts in the trial), CI has no Google client
 * or Reminders access, and which AI tools are installed depends on the machine.
 *
 * The window has already mounted and asked for these by then, and the answers stay cached, so
 * reload it to make every step read the stand-ins.
 */
async function standInFreshMac(app: ElectronApplication, page: Page) {
  await app.evaluate(({ app: electronApp, ipcMain }) => {
    ipcMain.removeHandler("license:refresh");
    ipcMain.handle("license:refresh", () => ({
      status: { state: "trial", daysLeft: 14 },
      checkoutUrl: "",
    }));
    // Signing in and allowing access succeed at once, as they would after the browser and macOS
    // prompts.
    let google = false;
    let reminders = "not-determined";
    let calendar = "not-determined";
    const accounts = () => ({
      google: {
        hasCredentials: true,
        connected: google,
        email: google ? "you@example.com" : null,
        clientIdHint: null,
        missingAccess: [],
      },
      gmail: { connected: false, email: null, rejected: false },
      reminders,
      calendar,
    });
    // The login item and API keys are stand-ins too: a test never registers a real login item
    // or writes a key to the Keychain. The login item stands in below DayBoard's own handler.
    let openAtLogin = false;
    electronApp.getLoginItemSettings = () =>
      ({ openAtLogin, status: openAtLogin ? "enabled" : "not-registered" }) as ReturnType<
        typeof electronApp.getLoginItemSettings
      >;
    electronApp.setLoginItemSettings = (settings) => {
      openAtLogin = Boolean(settings.openAtLogin);
    };
    const keys: Record<string, { configured: boolean; hint: string | null }> = Object.fromEntries(
      ["openai", "anthropic", "google", "xai", "mistral", "deepseek", "groq", "openrouter"].map(
        (provider) => [provider, { configured: false, hint: null }],
      ),
    );
    for (const channel of [
      "accounts:getStatus",
      "google:connect",
      "reminders:requestAccess",
      "calendar:requestAccess",
      "apiKeys:status",
      "apiKeys:save",
    ]) {
      ipcMain.removeHandler(channel);
    }
    ipcMain.handle("accounts:getStatus", accounts);
    ipcMain.handle("google:connect", () => {
      google = true;
      return accounts();
    });
    ipcMain.handle("reminders:requestAccess", () => {
      reminders = "full-access";
      return accounts();
    });
    ipcMain.handle("calendar:requestAccess", () => {
      calendar = "full-access";
      return accounts();
    });
    ipcMain.handle("apiKeys:status", () => keys);
    ipcMain.handle("apiKeys:save", (_event, payload: { provider: string; key: string }) => {
      keys[payload.provider] = { configured: true, hint: payload.key.slice(-4) };
      return keys[payload.provider];
    });
    ipcMain.removeHandler("ai:providerStatus");
    ipcMain.handle("ai:providerStatus", (_event, payload: { provider: string }) =>
      payload.provider === "claude"
        ? { ok: true, version: "2.1.0", signedIn: true }
        : { ok: false, reason: "missing", message: "This tool isn’t installed on this Mac." },
    );
  });
  await page.reload();
  await waitForWindowReady(page);
}

for (const theme of ["light", "dark"] as const) {
  test(`${theme}: a new install walks through the welcome once`, async ({
    playwright: _playwright,
  }, testInfo) => {
    const profile = await createNewInstallProfile();
    const first = await launchEmptyProfile(profile);
    const shot = (name: string) =>
      first.page.screenshot({
        path: testInfo.outputPath(`onboarding-${theme}-${name}.png`),
        animations: "disabled",
      });
    try {
      const page = first.page;
      await standInFreshMac(first.app, first.page);
      await useTheme(first.app, page, theme);

      const dialog = page.getByRole("dialog");
      const preview = dialog.getByRole("complementary", { name: "Example day" });
      await expect(dialog.getByRole("heading", { name: "Welcome to DayBoard" })).toBeVisible();
      await expect(dialog).toContainText("There’s no DayBoard account to create.");
      await expect(preview).toContainText("Design review");
      await expect(preview).toContainText("Pick up dry cleaning");
      // Nothing is focused with a ring on launch; Tab still moves into the dialog.
      await expect(dialog).toBeFocused();
      await shot("1-welcome");

      await dialog.getByRole("button", { name: "Get started" }).click();
      await expect(dialog.getByRole("heading", { name: "Connect your accounts" })).toBeVisible();
      await expect(dialog.getByText("Google", { exact: true })).toBeVisible();
      await expect(dialog.getByText("Apple Reminders", { exact: true })).toBeVisible();
      await expect(dialog.getByText("iCloud Calendars", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Sign in with Google" })).toBeVisible();
      // The two sources macOS grants from one prompt come before the browser sign-in.
      await expect(dialog.getByRole("button", { name: "Allow Access" })).toHaveCount(2);
      const top = async (title: string) =>
        (await dialog.getByText(title, { exact: true }).boundingBox())!.y;
      expect(await top("Apple Reminders")).toBeLessThan(await top("Google"));
      expect(await top("iCloud Calendars")).toBeLessThan(await top("Google"));
      // The example day beside the steps waits for each account.
      await expect(preview.getByText("Add a calendar")).toBeVisible();
      await expect(preview.getByText("Connect Google")).toBeVisible();
      await expect(preview.getByText("Connect Gmail")).toBeVisible();
      await expect(preview.getByText("Allow Reminders")).toBeVisible();
      await expect(preview).not.toContainText("Design review");
      // Opening at login is offered once there is a day to come back to, not before.
      const loginSwitch = dialog.getByRole("switch", { name: "Open DayBoard when you log in" });
      await expect(loginSwitch).toHaveCount(0);
      await shot("2-connect");

      // One click on the calendars already on this Mac fills in the first event.
      await dialog.getByRole("button", { name: "Allow Access" }).nth(1).click();
      await expect(preview).toContainText("Design review");
      await expect(preview.getByText("Add a calendar")).toHaveCount(0);
      await expect(loginSwitch).not.toBeChecked();
      await loginSwitch.click();
      await expect(loginSwitch).toBeChecked();
      expect(
        await page.evaluate(() =>
          (globalThis as AppGlobal).dayboard.ipc.invoke<{ openAtLogin: boolean }>(
            "startup:getLoginItem",
          ),
        ),
      ).toMatchObject({ openAtLogin: true });

      await dialog.getByRole("button", { name: "Sign in with Google" }).click();
      // Google sign-in always starts from the data disclosure.
      const disclosure = page.getByTestId("google-disclosure");
      await expect(disclosure).toContainText("Gmail isn’t part of this sign-in.");
      await disclosure.getByRole("button", { name: "Continue with Google" }).click();
      await expect(disclosure).toHaveCount(0);
      await expect(dialog.getByText("you@example.com")).toBeVisible();
      await expect(preview).toContainText("Design review");
      await expect(preview.getByText("Connect Google")).toHaveCount(0);
      // Gmail is its own step, with an app password, once Google is connected.
      await expect(dialog.getByText("Gmail", { exact: true })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Connect Gmail" })).toBeVisible();
      await dialog.getByRole("button", { name: "Allow Access" }).click();
      await expect(dialog.getByText("Allowed", { exact: true })).toHaveCount(2);
      await expect(preview).toContainText("Pick up dry cleaning");
      // Every row and the login offer show at once: macOS hides the scroll bar, so anything
      // below the fold would go unseen.
      expect(await stepOverflow(page)).toBe(0);
      await shot("2-connected");
      // Let the "Signed in" notice go before the next screenshots.
      await expect(page.getByText("Signed in as you@example.com")).toHaveCount(0, {
        timeout: 15_000,
      });

      await dialog.getByRole("button", { name: "Continue" }).click();
      await expect(dialog.getByRole("heading", { name: "Set up AI (optional)" })).toBeVisible();
      const providers = dialog.getByRole("radiogroup", { name: "AI provider" });
      await expect(providers.getByRole("radio")).toHaveCount(4);
      const codexName = providers.getByText("ChatGPT via Codex", { exact: true });
      await expect(codexName).toBeVisible();
      expect(await codexName.evaluate((label) => label.scrollWidth <= label.clientWidth)).toBe(
        true,
      );
      await expect(dialog).toContainText("Your AI trial has 14 days left");
      await expect(dialog).toContainText("Everything else in DayBoard stays free.");
      await expect(dialog).not.toContainText("$");
      // Nothing chosen: the step can be passed by without turning AI on.
      await expect(dialog.getByRole("button", { name: "Turn on AI" })).toHaveCount(0);
      // A tool that isn't installed can't be turned on; its row says why.
      await providers.getByRole("radio", { name: /ChatGPT/ }).click();
      await expect(dialog.getByRole("button", { name: "Turn on AI" })).toBeDisabled();
      await expect(dialog).toContainText("This tool isn’t installed on this Mac.");
      await expect(dialog.getByRole("button", { name: "Codex setup guide" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Check again" })).toBeVisible();
      await expect(dialog.getByRole("button", { name: "Sign in with ChatGPT" })).toHaveCount(0);
      // Someone with none of the tools can paste an API key without leaving the welcome.
      await dialog.getByRole("button", { name: "Use an API key instead…" }).click();
      const openAiKey = dialog.getByLabel("OpenAI API key");
      await expect(openAiKey).toBeVisible();
      await expect(dialog).toContainText("platform.openai.com");
      await expect(dialog.getByRole("button", { name: "Turn on AI" })).toBeDisabled();
      expect(await stepOverflow(page)).toBe(0);
      await shot("3-ai-api-key");
      await providers.getByRole("radio", { name: /Claude/ }).click();
      await expect(openAiKey).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "Turn on AI" })).toBeEnabled();
      await expect(preview).toContainText("Want a draft reply?");
      await shot("3-ai");
      await dialog.getByRole("button", { name: "Not now" }).click();

      await expect(dialog.getByRole("heading", { name: "You’re all set" })).toBeVisible();
      await expect(dialog).toContainText("Search and jump anywhere");
      await expect(dialog).toContainText("It’s also in the Help menu.");
      // The choice made on the connect step shows here too.
      await expect(
        dialog.getByRole("switch", { name: "Open DayBoard when you log in" }),
      ).toBeChecked();
      await expect(dialog).toContainText("DayBoard is in the menu bar, too");
      await expect(dialog.getByRole("button", { name: "Show Me" })).toBeVisible();
      expect(await stepOverflow(page)).toBe(0);
      await shot("4-done");

      // Back returns through the steps without saving anything.
      await dialog.getByRole("button", { name: "Back", exact: true }).click();
      await expect(dialog.getByRole("heading", { name: "Set up AI (optional)" })).toBeVisible();
      await dialog.getByRole("button", { name: "Continue" }).click();

      expect(await onboarded(page)).toBe(false);
      await dialog.getByRole("button", { name: "Start using DayBoard" }).click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => onboarded(page)).toBe(true);
      // "Not now" left AI off.
      expect(
        await page.evaluate(() =>
          (globalThis as AppGlobal).dayboard.ipc.invoke<{ ai: { enabled: boolean } }>(
            "settings:get",
          ),
        ),
      ).toMatchObject({ ai: { enabled: false } });
      expect(first.errors).toEqual([]);
    } finally {
      await first.close(false);
    }

    const second = await launchEmptyProfile(profile);
    try {
      await expect(second.page.getByRole("button", { name: /^Agenda\b/ }).first()).toBeVisible();
      await expect(second.page.getByRole("dialog")).toHaveCount(0);
      expect(second.errors).toEqual([]);
    } finally {
      await second.close();
    }
  });
}

test("Turn on AI saves the chosen provider and moves on", async () => {
  const app = await launchEmptyProfile(await createNewInstallProfile());
  try {
    const page = app.page;
    await standInFreshMac(app.app, app.page);
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Get started" }).click();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await dialog
      .getByRole("radiogroup", { name: "AI provider" })
      .getByRole("radio", { name: /Claude/ })
      .click();
    await dialog.getByRole("button", { name: "Turn on AI" }).click();
    // AI turns on only after the data-sharing consent.
    const consent = page.getByRole("alertdialog", { name: "Turn on AI features?" });
    await expect(consent.getByTestId("ai-disclosure")).toContainText(
      "that feature needs to Claude,",
    );
    // A subscription CLI may train depending on the user's plan, so Google data is withheld.
    await expect(consent.getByTestId("ai-disclosure")).toContainText(
      "Google Calendar and Google Tasks aren't shared with this provider",
    );
    await consent.getByRole("button", { name: "Turn On AI", exact: true }).click();
    await expect(consent).toHaveCount(0);
    await expect(dialog.getByRole("heading", { name: "You’re all set" })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (globalThis as AppGlobal).dayboard.ipc.invoke<{
            ai: { enabled: boolean; provider: string; providerChosen: boolean };
          }>("settings:get"),
        ),
      )
      .toMatchObject({ ai: { enabled: true, provider: "claude", providerChosen: true } });

    // Back on the AI step, the provider in use is already chosen and nothing needs saving.
    await dialog.getByRole("button", { name: "Back", exact: true }).click();
    await expect(
      dialog
        .getByRole("radiogroup", { name: "AI provider" })
        .getByRole("radio", { name: /Claude/ }),
    ).toBeChecked();
    await expect(dialog.getByRole("button", { name: "Turn on AI" })).toHaveCount(0);
    await dialog.getByRole("button", { name: "Continue" }).click();
    await dialog.getByRole("button", { name: "Start using DayBoard" }).click();
    await expect(dialog).toHaveCount(0);
    expect(app.errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("an API key pasted in the welcome turns AI on", async () => {
  const app = await launchEmptyProfile(await createNewInstallProfile());
  try {
    const page = app.page;
    await standInFreshMac(app.app, app.page);
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Get started" }).click();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await dialog.getByRole("button", { name: "Use an API key instead…" }).click();
    const enable = dialog.getByRole("button", { name: "Turn on AI" });
    await expect(enable).toBeDisabled();
    // Another provider's key can be chosen from the same place.
    await dialog.getByRole("combobox", { name: "API key provider" }).click();
    await page.getByRole("option", { name: "Anthropic API" }).click();
    await expect(dialog).toContainText("console.anthropic.com");
    await dialog.getByLabel("Anthropic API key").fill("sk-ant-test-1234");
    await dialog.getByRole("button", { name: "Save Key" }).click();
    await expect(dialog).toContainText("Saved key ending in 1234.");
    await expect(dialog.getByLabel("Anthropic API key")).toHaveValue("");
    // The key alone turns nothing on: AI still waits for the data-sharing consent.
    expect(
      await page.evaluate(() =>
        (globalThis as AppGlobal).dayboard.ipc.invoke<{ ai: { enabled: boolean } }>("settings:get"),
      ),
    ).toMatchObject({ ai: { enabled: false } });
    await expect(enable).toBeEnabled();
    await enable.click();
    const consent = page.getByRole("alertdialog", { name: "Turn on AI features?" });
    await consent.getByRole("button", { name: "Turn On AI", exact: true }).click();
    await expect(consent).toHaveCount(0);
    await expect(dialog.getByRole("heading", { name: "You’re all set" })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() =>
          (globalThis as AppGlobal).dayboard.ipc.invoke<{
            ai: { enabled: boolean; provider: string; providerChosen: boolean };
          }>("settings:get"),
        ),
      )
      .toMatchObject({ ai: { enabled: true, provider: "anthropic", providerChosen: true } });
    expect(app.errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("a skipped welcome leaves the setup steps on Home until they are done or hidden", async ({
  playwright: _playwright,
}, testInfo) => {
  const profile = await createNewInstallProfile();
  const app = await launchEmptyProfile(profile);
  const checklistOn = () =>
    app.page.evaluate(async () => {
      const settings = await (globalThis as AppGlobal).dayboard.ipc.invoke<{
        general: { setupChecklist: boolean };
      }>("settings:get");
      return settings.general.setupChecklist;
    });
  try {
    const page = app.page;
    await standInFreshMac(app.app, page);
    await page.getByRole("dialog").getByRole("button", { name: "Skip setup" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    // Nothing is connected: Home says how to start instead of showing a board of zeros.
    const steps = page.getByTestId("setup-checklist");
    await expect(steps.getByRole("heading", { name: "Set up DayBoard" })).toBeVisible();
    await expect(steps).toContainText("Nothing is connected yet");
    await expect(steps.getByText("Apple Reminders", { exact: true })).toBeVisible();
    await expect(steps.getByText("iCloud Calendars", { exact: true })).toBeVisible();
    await expect(steps.getByText("Google Tasks and Calendar", { exact: true })).toBeVisible();
    // Gmail needs the Google account first.
    await expect(steps.getByText("Gmail", { exact: true })).toHaveCount(0);
    // An empty board can't be dismissed into zeros.
    await expect(steps.getByRole("button", { name: "Hide" })).toHaveCount(0);
    await page.screenshot({
      path: testInfo.outputPath("home-setup-empty.png"),
      animations: "disabled",
    });

    // One click connects the first source, and the steps keep count.
    await steps.getByRole("button", { name: "Allow Access" }).first().click();
    await expect(steps.getByRole("heading", { name: "Finish setting up" })).toBeVisible();
    await expect(steps).toContainText("1 of 4 done");
    await expect(steps).not.toContainText("Nothing is connected yet");

    // The skip path offers the login item too; nothing registers it before this click.
    const login = () =>
      page.evaluate(() =>
        (globalThis as AppGlobal).dayboard.ipc.invoke<{ openAtLogin: boolean }>(
          "startup:getLoginItem",
        ),
      );
    expect(await login()).toMatchObject({ openAtLogin: false });
    await steps.getByRole("button", { name: "Turn On", exact: true }).click();
    await expect.poll(login).toMatchObject({ openAtLogin: true });
    await expect(steps).toContainText("2 of 4 done");
    await expect(steps).toContainText("DayBoard also sits in the menu bar");
    await page.screenshot({
      path: testInfo.outputPath("home-setup-partial.png"),
      animations: "disabled",
    });

    // Hiding it is remembered.
    expect(await checklistOn()).toBe(true);
    await steps.getByRole("button", { name: "Hide" }).click();
    await expect(steps).toHaveCount(0);
    await expect.poll(checklistOn).toBe(false);
    expect(app.errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("turning the login item off in Settings updates Home's setup steps", async () => {
  const app = await launchEmptyProfile(await createNewInstallProfile());
  try {
    await standInFreshMac(app.app, app.page);
    await app.page.getByRole("dialog").getByRole("button", { name: "Skip setup" }).click();
    const steps = app.page.getByTestId("setup-checklist");
    const turnOn = steps.getByRole("button", { name: "Turn On", exact: true });
    await turnOn.click();
    await expect(turnOn).toHaveCount(0);

    await app.page.evaluate(() =>
      (globalThis as AppGlobal).dayboard.ipc.invoke("window:openSettings"),
    );
    const findSettings = () =>
      app.app.windows().find((window) => /settings-window/.test(window.url()));
    await expect.poll(() => findSettings() !== undefined).toBe(true);
    const toggle = findSettings()!.getByRole("switch", { name: "Start at login" });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(turnOn).toBeVisible();
    expect(app.errors).toEqual([]);
  } finally {
    await app.close();
  }
});

test("Skip setup and Escape both finish the welcome; existing settings never show it", async () => {
  const skipped = await launchEmptyProfile(await createNewInstallProfile());
  try {
    const dialog = skipped.page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Welcome to DayBoard" })).toBeVisible();
    await dialog.getByRole("button", { name: "Skip setup" }).click();
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => onboarded(skipped.page)).toBe(true);
    expect(skipped.errors).toEqual([]);
  } finally {
    await skipped.close();
  }

  const escaped = await launchEmptyProfile(await createNewInstallProfile());
  try {
    const dialog = escaped.page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Welcome to DayBoard" })).toBeVisible();
    await escaped.page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect.poll(() => onboarded(escaped.page)).toBe(true);
    expect(escaped.errors).toEqual([]);
  } finally {
    await escaped.close();
  }

  // A settings file saved before the welcome existed (no `general.onboarded`) counts as done.
  const existing = await launchEmptyProfile();
  try {
    await expect(existing.page.getByRole("button", { name: /^Agenda\b/ }).first()).toBeVisible();
    await expect(existing.page.getByRole("dialog")).toHaveCount(0);
    expect(await onboarded(existing.page)).toBe(true);
  } finally {
    await existing.close();
  }
});

test("demo mode opens on the dashboard; Help → Welcome to DayBoard… shows the welcome", async () => {
  const demo = await launchDemo(await createTestProfile());
  try {
    const page = demo.page;
    await expect(page.getByRole("button", { name: /^Agenda\b/ }).first()).toBeVisible();
    await expect(page.getByRole("dialog")).toHaveCount(0);

    await demo.app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("welcome")?.click(),
    );
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByRole("heading", { name: "Welcome to DayBoard" })).toBeVisible();
    await dialog.getByRole("button", { name: "Get started" }).click();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(dialog).toContainText("Demo mode uses sample AI responses.");
    await dialog.getByRole("button", { name: "Skip setup" }).click();
    await expect(dialog).toHaveCount(0);

    // It opens again each time it's asked for, from the first step.
    await demo.app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("welcome")?.click(),
    );
    await expect(dialog.getByRole("heading", { name: "Welcome to DayBoard" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("ChatGPT onboarding waits for a confirmed local sign-in and explicit AI consent", async () => {
  const profile = await createNewInstallProfile();
  const first = await launchEmptyProfile(profile);
  try {
    await standInFreshMac(first.app, first.page);
    await first.app.evaluate(({ ipcMain }) => {
      const state = { signedIn: false };
      (globalThis as unknown as { codexOnboarding: typeof state }).codexOnboarding = state;
      ipcMain.removeHandler("ai:providerStatus");
      ipcMain.handle(
        "ai:providerStatus",
        (_event, input: { provider: string; verify?: boolean }) => {
          if (input.verify) throw new Error("Onboarding requested an inference test");
          if (input.provider !== "codex") return { ok: false, reason: "missing", message: "" };
          return state.signedIn
            ? { ok: true, version: "codex-cli 0.172.0", signedIn: true }
            : { ok: false, reason: "not-logged-in", message: "Sign in with ChatGPT." };
        },
      );
      ipcMain.removeHandler("ai:cliSignIn");
      ipcMain.handle("ai:cliSignIn", () => ({
        kind: "browser",
        url: "https://auth.example.com/sign-in",
      }));
    });

    const dialog = first.page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Get started" }).click();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await dialog.getByRole("radio", { name: /ChatGPT via Codex/ }).click();
    const enable = dialog.getByRole("button", { name: "Turn on AI" });
    await expect(enable).toBeDisabled();
    await dialog.getByRole("button", { name: "Sign in with ChatGPT" }).click();
    await expect(dialog.getByText("Finish in your browser…")).toBeVisible();
    await expect(enable).toBeDisabled();
    await first.app.evaluate(({ BrowserWindow }) => {
      (
        globalThis as unknown as { codexOnboarding: { signedIn: boolean } }
      ).codexOnboarding.signedIn = true;
      for (const window of BrowserWindow.getAllWindows())
        window.webContents.send("dayboard:notification", {
          channel: "ai:cliSignInFinished",
          params: { provider: "codex", ok: true },
        });
    });
    await expect(enable).toBeEnabled();
    await enable.click();
    await expect(first.page.getByTestId("ai-disclosure")).toBeVisible();
    expect(
      await first.page.evaluate(() =>
        (globalThis as AppGlobal).dayboard.ipc.invoke<{
          ai: { enabled: boolean; providerChosen: boolean };
        }>("settings:get"),
      ),
    ).toMatchObject({ ai: { enabled: false, providerChosen: false } });
    expect(first.errors).toEqual([]);
  } finally {
    await first.close();
  }
});
