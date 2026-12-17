import { expect, test } from "@playwright/test";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { launchDemo } from "./fixtures";

test("searches across settings, navigates with the keyboard, and clears safely", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const opened = demo.app.waitForEvent("window", (page) =>
      page.url().includes("settings-window"),
    );
    await demo.page.evaluate(() =>
      (globalThis as typeof globalThis & { dayboard: DayboardBridge }).dayboard.ipc.invoke(
        "window:openSettings",
      ),
    );
    const settings = await opened;
    const search = settings.getByRole("searchbox", { name: "Search settings" });
    await search.fill("download automatically");
    await expect(settings.getByRole("button", { name: /App updates/ })).toBeVisible();
    await search.press("Enter");
    await expect(settings.getByRole("tab", { name: "Updates", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(settings.locator("#settings-search-updates")).toBeFocused();
    await expect(search).toHaveValue("");

    await search.fill("no-such-setting");
    await expect(settings.getByText("No settings found", { exact: true })).toBeVisible();
    await search.press("Escape");
    await expect(search).toHaveValue("");
    await expect(settings.getByRole("tab", { name: "Updates", exact: true })).toBeVisible();

    await search.fill("usage check-in");
    await expect(settings.getByText("No settings found", { exact: true })).toBeVisible();
    await search.fill("dark theme");
    const appearance = settings.getByRole("button", { name: /Appearance/ });
    await search.press("Tab");
    await expect(appearance).toBeFocused();
    await settings.screenshot({
      path: testInfo.outputPath("settings-search.png"),
      animations: "disabled",
      scale: "css",
    });
    await appearance.press("Escape");
    await expect(search).toBeFocused();
    await expect(search).toHaveValue("");

    await search.fill("dark theme");
    await settings.getByRole("button", { name: /Appearance/ }).click();
    await expect(settings.getByRole("tab", { name: "General", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(settings.locator("#settings-search-appearance")).toBeFocused();
    await search.fill("mail notifications");
    await search.press("Enter");
    await expect(settings.locator("#settings-search-mail")).toBeFocused();
    await search.fill("iCloud");
    await search.press("Enter");
    await expect(settings.locator("#settings-search-mac-calendars")).toBeFocused();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
