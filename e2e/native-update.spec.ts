import { expect, test } from "@playwright/test";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import {
  clickMenu,
  findPage,
  inDayBoard,
  invoke,
  isRunning,
  openApp,
  quitApp,
  run,
} from "./native-app";

const appPath = process.env.DAYBOARD_UPDATE_APP ?? "";
const target = process.env.DAYBOARD_UPDATE_TO ?? "";

// The published previous release finds, downloads and installs the published new one. Nothing is
// replaced: GitHub's release feed, Squirrel.Mac and the Keychain are the real ones. It uses the
// account's own DayBoard data, because the relaunch after an update drops any test profile, so it
// only ever runs on a throwaway CI Mac.
test.skip(
  process.platform !== "darwin" || process.env.GITHUB_ACTIONS !== "true" || !appPath || !target,
  "Runs only on GitHub's macOS runner, against an installed release.",
);

async function installedVersion(): Promise<string> {
  const plist = path.join(appPath, "Contents/Info.plist");
  return run("/usr/bin/plutil", [
    "-extract",
    "CFBundleShortVersionString",
    "raw",
    "-o",
    "-",
    plist,
  ]).then(
    ({ stdout }) => stdout.trim(),
    // The bundle is missing for a moment while the update swaps it.
    () => "",
  );
}

test("the previous release updates itself and keeps settings and the saved key", async ({
  playwright: _playwright,
}, testInfo) => {
  test.setTimeout(10 * 60_000);
  const screenshot = (name: string) =>
    run("/usr/sbin/screencapture", ["-x", testInfo.outputPath(`${name}.png`)]);
  const profile = path.join(homedir(), "Library/Application Support/DayBoard");
  const previous = await installedVersion();
  expect(previous).not.toBe(target);
  expect(await isRunning()).toBe(false);

  // Set up already, with the daily check-in off so this Mac isn't counted as someone's install.
  await mkdir(profile);
  await writeFile(
    path.join(profile, "settings.json"),
    JSON.stringify({
      general: { onboarded: true, setupChecklist: false, userName: "Update Check" },
      privacy: { usageCheckIn: false },
    }),
  );
  // Made up, and in the shape the app checks for. AI stays off, so nothing uses it.
  const key = `sk-${"made-up-".repeat(4)}1234`;
  const expectKept = async (page: Parameters<typeof invoke>[0]) => {
    expect(await invoke(page, "settings:get")).toMatchObject({
      general: { onboarded: true, userName: "Update Check" },
      privacy: { usageCheckIn: false },
    });
    expect(await invoke(page, "apiKeys:status")).toMatchObject({
      openai: { configured: true, hint: "1234" },
    });
  };

  let { browser, page } = await openApp(appPath);
  await invoke(page, "apiKeys:save", { provider: "openai", key });
  await expectKept(page);
  const savedKey = await readFile(path.join(profile, "openai-key.bin"));

  await test.step("it finds the new release, downloads it and relaunches", async () => {
    await clickMenu("DayBoard", "Check for Updates…");
    const update = await findPage(browser, "update-window.html");
    await expect(update.getByRole("heading", { name: /new version of DayBoard/ })).toBeVisible({
      timeout: 60_000,
    });
    await expect(update.locator("header")).toContainText(`DayBoard ${target}`);
    await screenshot("1-update-found");
    const install = update.getByRole("button", { name: "Install and Relaunch" });
    await install.click();
    // Releases up to 1.3.28 download on the first click and need a second one to install.
    const [major, minor, patch] = previous.split(".").map(Number);
    if (major === 1 && minor === 3 && patch <= 28) {
      await expect(update.getByRole("status")).toHaveText("Ready to Install", {
        timeout: 300_000,
      });
      await screenshot("2-ready");
      await install.click();
    }
    await expect.poll(installedVersion, { timeout: 480_000 }).toBe(target);
    await browser.close();
    await expect
      .poll(() => inDayBoard("count windows").catch(() => "0"), { timeout: 60_000 })
      .not.toBe("0");
    // This launch has no debugging port to wait on, so give the window time to load.
    await setTimeout(10_000);
    await screenshot("3-relaunched");
  });

  await test.step("macOS accepts the updated app", async () => {
    await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", appPath]);
    await run("/usr/bin/xcrun", ["stapler", "validate", appPath]);
    const { stderr } = await run("/usr/sbin/spctl", ["-a", "-vv", "-t", "exec", appPath]);
    expect(stderr).toContain("source=Notarized Developer ID");
  });

  // The relaunched app has no debugging port, so it is opened once more to look inside.
  await clickMenu("DayBoard", "Quit DayBoard");
  await expect.poll(isRunning, { timeout: 15_000 }).toBe(false);
  ({ browser, page } = await openApp(appPath));
  await test.step("the new version keeps the settings and reads the saved key", async () => {
    expect(await invoke(page, "updates:status")).toMatchObject({ currentVersion: target });
    await expectKept(page);
    expect((await readFile(path.join(profile, "openai-key.bin"))).equals(savedKey)).toBe(true);
    // Until its settings load, the window shows the Mac account's name instead of the saved one.
    await expect(page.getByText("Update Check", { exact: true })).toBeVisible();
    await expect(page.getByText("Loading…", { exact: true })).toHaveCount(0);
    await page.screenshot({ path: testInfo.outputPath("4-updated-page.png") });
    await screenshot("4-updated-now");
    await setTimeout(5_000);
    await screenshot("4-updated");
  });
  await quitApp(browser);
  await expect(access(path.join(profile, "usage-checkin.json"))).rejects.toThrow();
});
