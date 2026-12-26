import { chromium, expect, test, type Browser, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { mkdtemp, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { waitForWindowReady } from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

const run = promisify(execFile);
const PORT = 9333;
const appPath = process.env.DAYBOARD_NATIVE_APP ?? "";

// A first launch of the packaged app with nothing replaced: the real login item, Keychain, menu
// bar icon and macOS permission prompt, which the other specs stand in for. It writes to the
// signed-in account's login items and Keychain, so it only ever runs on a throwaway CI Mac.
test.skip(
  process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || !appPath,
  "Runs only on GitHub's macOS runner, against a packaged app.",
);

async function osascript(script: string): Promise<string> {
  return (await run("/usr/bin/osascript", ["-e", script])).stdout.trim();
}

function inDayBoard(script: string): Promise<string> {
  return osascript(`tell application "System Events" to tell process "DayBoard" to ${script}`);
}

function clickMenu(menu: string, item: string): Promise<string> {
  return inDayBoard(`click menu item "${item}" of menu 1 of menu bar item "${menu}" of menu bar 1`);
}

async function isRunning(): Promise<boolean> {
  return run("/usr/bin/pgrep", ["-x", "DayBoard"]).then(
    () => true,
    () => false,
  );
}

/** Opens the app as Finder does, so macOS ties its permissions and login item to DayBoard. */
async function openApp(profile: string): Promise<{ browser: Browser; page: Page }> {
  await run("/usr/bin/open", [
    "-n",
    "-a",
    appPath,
    "--env",
    `DAYBOARD_USER_DATA=${profile}`,
    "--args",
    `--remote-debugging-port=${PORT}`,
  ]);
  await expect
    .poll(
      () =>
        fetch(`http://127.0.0.1:${PORT}/json/version`).then(
          (response) => response.ok,
          () => false,
        ),
      { timeout: 60_000 },
    )
    .toBe(true);
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${PORT}`);
  const page = await findPage(browser, "main-window.html");
  await waitForWindowReady(page);
  return { browser, page };
}

async function findPage(browser: Browser, name: string): Promise<Page> {
  const find = () =>
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((page) => page.url().includes(name));
  await expect.poll(() => find() !== undefined, { timeout: 30_000 }).toBe(true);
  return find()!;
}

async function quitApp(browser: Browser) {
  await clickMenu("DayBoard", "Quit DayBoard");
  await expect.poll(isRunning, { timeout: 15_000 }).toBe(false);
  await browser.close();
}

function invoke<T>(page: Page, channel: string, payload?: unknown): Promise<T> {
  return page.evaluate(
    ([name, value]) => (globalThis as AppGlobal).dayboard.ipc.invoke<T>(name as string, value),
    [channel, payload] as const,
  );
}

test("a new install sets up with the real login item, menu bar, Keychain and Reminders prompt", async ({
  playwright: _playwright,
}, testInfo) => {
  test.setTimeout(240_000);
  // The runner's virtual display draws late; the pause lets it catch up with the page.
  const screenshot = async (name: string) => {
    await page.waitForTimeout(1_500);
    await run("/usr/sbin/screencapture", ["-x", testInfo.outputPath(`${name}.png`)]);
  };
  const profile = await mkdtemp(path.join(tmpdir(), "dayboard-native-setup-"));
  expect(await isRunning()).toBe(false);

  let { browser, page } = await openApp(profile);
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Welcome to DayBoard" })).toBeVisible();
  await screenshot("1-first-launch");
  await dialog.getByRole("button", { name: "Skip setup" }).click();
  await expect(dialog).toHaveCount(0);
  const steps = page.getByTestId("setup-checklist");
  await expect(steps.getByRole("heading", { name: "Set up DayBoard" })).toBeVisible();
  // Three, not four: this build carries no Google client, so it offers no Google step.
  await expect(steps).toContainText("0 of 3 done");
  await expect(steps.getByRole("button", { name: "Allow Access" })).toHaveCount(2);

  await test.step("the login item turns on from Home and off from Settings", async () => {
    const login = () =>
      invoke<{ openAtLogin: boolean; status?: string }>(page, "startup:getLoginItem");
    expect(await login()).toMatchObject({ openAtLogin: false });
    await steps.getByRole("button", { name: "Turn On", exact: true }).click();
    await expect.poll(login).toEqual({ openAtLogin: true, status: "enabled" });
    await expect(steps).toContainText("1 of 3 done");
    // macOS's own list, not only what the app reads back.
    const items = (await run("/usr/bin/sudo", ["-n", "/usr/bin/sfltool", "dumpbtm"])).stdout;
    await testInfo.attach("login-items", { body: items, contentType: "text/plain" });
    expect(items).toContain("com.mileschu.dayboard");
    await screenshot("2-login-item-on");

    await clickMenu("DayBoard", "Settings…");
    const settings = await findPage(browser, "settings-window.html");
    const toggle = settings.getByRole("switch", { name: "Start at login" });
    await expect(toggle).toBeChecked();
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    expect(await login()).toMatchObject({ openAtLogin: false });
    // Home follows a change made in Settings.
    await expect(steps).toContainText("0 of 3 done");
    await settings.close();
  });

  await test.step("Show Me opens the panel under the menu bar icon", async () => {
    await steps.getByRole("button", { name: "Show Me" }).click();
    const panel = await findPage(browser, "panel-window.html");
    const bounds = () =>
      panel.evaluate(() => {
        const view = globalThis as unknown as Record<string, number>;
        return { x: view.screenX, y: view.screenY, width: view.outerWidth };
      });
    await expect.poll(() => panel.evaluate("document.visibilityState")).toBe("visible");
    const icon = (await inDayBoard("get {position, size} of menu bar item 1 of menu bar 2"))
      .split(", ")
      .map(Number);
    const [iconX, iconY, iconWidth, iconHeight] = icon;
    const placed = await bounds();
    await screenshot("3-show-me");
    await testInfo.attach("panel-placement", {
      body: JSON.stringify({ icon, placed }),
      contentType: "application/json",
    });
    // Horizontally the icon sits over the panel; the panel starts just below the menu bar.
    expect(iconX + iconWidth / 2).toBeGreaterThan(placed.x);
    expect(iconX + iconWidth / 2).toBeLessThan(placed.x + placed.width);
    expect(placed.y).toBeGreaterThanOrEqual(iconY + iconHeight - 4);
    expect(placed.y).toBeLessThan(iconY + iconHeight + 40);
    await panel.keyboard.press("Escape");
  });

  // Made up, and in the shape the app checks for. AI stays off, so nothing uses it.
  const key = `sk-${"made-up-".repeat(4)}1234`;
  await test.step("Help reopens the welcome, and a key is saved in the Keychain", async () => {
    await clickMenu("Help", "Welcome to DayBoard…");
    await dialog.getByRole("button", { name: "Get started" }).click();
    await dialog.getByRole("button", { name: "Continue" }).click();
    await dialog.getByRole("button", { name: "Use an API key instead…" }).click();
    const field = dialog.getByLabel("OpenAI API key");
    await field.fill("test-123");
    await dialog.getByRole("button", { name: "Save Key" }).click();
    await expect(page.getByText("OpenAI keys start with sk-.").first()).toBeVisible();
    await screenshot("4-key-refused");
    await field.fill(key);
    await dialog.getByRole("button", { name: "Save Key" }).click();
    await expect(dialog).toContainText("Saved key ending in 1234.");
    await screenshot("5-key-saved");
    const stored = await readFile(path.join(profile, "openai-key.bin"));
    expect(stored.length).toBeGreaterThan(0);
    expect(stored.includes(key)).toBe(false);
    // The encryption key's Keychain entry exists. This reads its attributes, never its value.
    await run("/usr/bin/security", ["find-generic-password", "-s", "DayBoard Safe Storage"]);
    await dialog.getByRole("button", { name: "Skip setup" }).click();
    await expect(dialog).toHaveCount(0);
  });

  await quitApp(browser);

  ({ browser, page } = await openApp(profile));
  await test.step("a second launch keeps the setup and reads the saved key back", async () => {
    await expect(page.getByTestId("setup-checklist")).toContainText("0 of 3 done");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    expect(
      await invoke<Record<string, { configured: boolean; hint: string | null }>>(
        page,
        "apiKeys:status",
      ),
    ).toMatchObject({ openai: { configured: true, hint: "1234" } });
  });

  // Last, because the prompt stays unanswered: granting access is a person's decision, and
  // onboarding.spec.ts covers what Home shows once it is allowed.
  await test.step("Allow Access asks for Reminders once, through macOS", async () => {
    await page
      .getByTestId("setup-checklist")
      .getByRole("button", { name: "Allow Access" })
      .first()
      .click();
    const prompt = () =>
      osascript(
        'tell application "System Events" to tell process "UserNotificationCenter" to get value of static texts of window 1',
      ).catch(() => "");
    try {
      await expect.poll(prompt, { timeout: 20_000 }).toMatch(/DayBoard.*Reminders/s);
    } finally {
      await screenshot("6-reminders-prompt");
    }
  });

  // An unanswered prompt is nothing to save, so quitting must not stop to ask about it.
  await quitApp(browser);
  await expect
    .poll(() =>
      run("/usr/bin/pgrep", ["-x", "reminders-helper"]).then(
        () => true,
        () => false,
      ),
    )
    .toBe(false);
});
