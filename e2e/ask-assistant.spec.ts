import { expect, test, type Page } from "@playwright/test";
import type { AIProvider, AppSettings } from "../main/shared-types";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { launchDemo, waitForWindowReady, type DemoApp } from "./fixtures";

const taskTitle = "Prep slides for roadmap sync";
const withheld = /Ask Assistant isn't available for Google Tasks and Google Calendar items/;

/** Treats the sample items as real accounts' data, which demo mode never withholds. */
async function useProvider(demo: DemoApp, provider: AIProvider) {
  const settings = await demo.page.evaluate(() =>
    (
      globalThis as typeof globalThis & { dayboard: DayboardBridge }
    ).dayboard.ipc.invoke<AppSettings>("settings:get"),
  );
  // The Assistant's own pick decides, not the default provider.
  settings.ai.provider = provider === "openai" ? "codex" : "openai";
  settings.ai.assistantProvider = provider;
  await demo.app.evaluate(({ ipcMain }, settings) => {
    ipcMain.removeHandler("app:isDemo");
    ipcMain.handle("app:isDemo", () => false);
    ipcMain.removeHandler("settings:get");
    ipcMain.handle("settings:get", () => settings);
  }, settings);
  await demo.page.waitForLoadState("load");
  await demo.page.reload();
  await waitForWindowReady(demo.page);
}

async function openTask(page: Page) {
  await page
    .getByRole("button")
    .filter({ has: page.getByText("Tasks", { exact: true }) })
    .first()
    .click();
  await page.getByRole("button", { name: `Open ${taskTitle}`, exact: true }).click();
  const dialog = page.getByRole("dialog", { name: taskTitle });
  await expect(dialog).toBeVisible();
  return dialog;
}

test("Ask Assistant won't send a Google task to a provider that can't get Google data", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    await useProvider(demo, "codex");
    const dialog = await openTask(demo.page);
    await expect(dialog.getByRole("button", { name: "Ask Assistant" })).toBeDisabled();
    await expect(dialog.getByText(withheld)).toBeVisible();
    await demo.page.screenshot({
      path: testInfo.outputPath("ask-assistant-withheld.png"),
      animations: "disabled",
    });
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Ask Assistant sends a Google task to a provider that may get Google data", async () => {
  const demo = await launchDemo();
  try {
    await useProvider(demo, "openai");
    const dialog = await openTask(demo.page);
    await expect(dialog.getByText(withheld)).toHaveCount(0);
    await dialog.getByRole("button", { name: "Ask Assistant" }).click();
    await expect(demo.page.getByText(`Task: ${taskTitle}`).first()).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
