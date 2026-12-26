import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { waitForWindowReady } from "./fixtures";

// Drives an installed, packaged app from outside, for the specs that run on a throwaway CI Mac.

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

export const run = promisify(execFile);
const PORT = 9333;

export async function osascript(script: string): Promise<string> {
  return (await run("/usr/bin/osascript", ["-e", script])).stdout.trim();
}

export function inDayBoard(script: string): Promise<string> {
  return osascript(`tell application "System Events" to tell process "DayBoard" to ${script}`);
}

export function clickMenu(menu: string, item: string): Promise<string> {
  return inDayBoard(`click menu item "${item}" of menu 1 of menu bar item "${menu}" of menu bar 1`);
}

export async function isRunning(): Promise<boolean> {
  return run("/usr/bin/pgrep", ["-x", "DayBoard"]).then(
    () => true,
    () => false,
  );
}

/**
 * Opens the app as Finder does, so macOS ties its permissions and login item to DayBoard. Without
 * a profile it uses the account's own DayBoard data.
 */
export async function openApp(
  appPath: string,
  profile?: string,
): Promise<{ browser: Browser; page: Page }> {
  await run("/usr/bin/open", [
    "-n",
    "-a",
    appPath,
    ...(profile ? ["--env", `DAYBOARD_USER_DATA=${profile}`] : []),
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

export async function findPage(browser: Browser, name: string): Promise<Page> {
  const find = () =>
    browser
      .contexts()
      .flatMap((context) => context.pages())
      .find((page) => page.url().includes(name));
  await expect.poll(() => find() !== undefined, { timeout: 30_000 }).toBe(true);
  return find()!;
}

export async function quitApp(browser: Browser) {
  await clickMenu("DayBoard", "Quit DayBoard");
  await expect.poll(isRunning, { timeout: 15_000 }).toBe(false);
  await browser.close();
}

export function invoke<T>(page: Page, channel: string, payload?: unknown): Promise<T> {
  return page.evaluate(
    ([name, value]) => (globalThis as AppGlobal).dayboard.ipc.invoke<T>(name as string, value),
    [channel, payload] as const,
  );
}
