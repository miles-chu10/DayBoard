import { expect, test } from "@playwright/test";
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { createTestProfile, launchDemo, launchEmptyProfile } from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

test("empty normal profile is usable without accounts or merchant configuration", async () => {
  const expectedLicenseState = process.env.DAYBOARD_E2E_LICENSE_MODE ?? "unconfigured";
  expect(["unconfigured", "disabled"]).toContain(expectedLicenseState);
  const empty = await launchEmptyProfile();
  try {
    await expect(empty.page.getByRole("button", { name: /^Agenda\b/ }).first()).toBeVisible();
    expect(
      await empty.page.evaluate(() => (globalThis as AppGlobal).dayboard.ipc.invoke("app:isDemo")),
    ).toBe(false);
    expect(
      await empty.page.evaluate(() =>
        (globalThis as AppGlobal).dayboard.ipc.invoke("license:status"),
      ),
    ).toMatchObject({ status: { state: expectedLicenseState }, checkoutUrl: "" });
    await empty.page.evaluate(() =>
      (globalThis as AppGlobal).dayboard.ipc.invoke("window:openSettings", { tab: "license" }),
    );
    await expect
      .poll(() => empty.app.windows().find((page) => /settings-window/.test(page.url())))
      .toBeTruthy();
    const settings = empty.app.windows().find((page) => /settings-window/.test(page.url()))!;
    await expect(settings.getByRole("tab", { name: "License", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    );
    await expect(
      settings.getByText(
        expectedLicenseState === "disabled" ? "Community build" : "Preview build",
        {
          exact: true,
        },
      ),
    ).toBeVisible();
    await expect(settings.getByRole("textbox", { name: "License key" })).toHaveCount(0);
    await expect(settings.getByRole("button", { name: /Buy DayBoard/ })).toHaveCount(0);
    await expect(empty.page.locator("body")).not.toContainText("Alex Rivera");
    expect((await readdir(empty.profile)).some((file) => file.includes("license"))).toBe(false);
    expect(empty.errors).toEqual([]);
  } finally {
    await empty.close();
  }
});

test("a damaged settings file opens the app and says where the old one went", async ({
  playwright: _playwright,
}, testInfo) => {
  const profile = await createTestProfile();
  const file = path.join(profile, "demo-settings.json");
  const damaged = '{"general": {"detailView": "dia';
  await writeFile(file, damaged);
  const demo = await launchDemo(profile);
  try {
    await expect(demo.page.getByRole("button", { name: /^Agenda\b/ }).first()).toBeVisible();
    const copy = (await readdir(profile)).find((name) => name.includes(".damaged-"));
    expect(copy).toBeTruthy();
    expect(await readFile(path.join(profile, copy!), "utf8")).toBe(damaged);
    const notice = demo.page.getByRole("status").filter({ hasText: "settings file was damaged" });
    await expect(notice).toBeVisible();
    await expect(notice.getByRole("button", { name: "Show Old File" })).toBeVisible();
    await demo.page.screenshot({ path: testInfo.outputPath("damaged-settings.png") });
    await notice.getByRole("button", { name: "Dismiss" }).click();
    await expect(notice).toHaveCount(0);
    await demo.page.reload();
    await expect(demo.page.getByRole("button", { name: /^Agenda\b/ }).first()).toBeVisible();
    expect(
      await demo.page.evaluate(() =>
        (globalThis as AppGlobal).dayboard.ipc.invoke("settings:recovery"),
      ),
    ).toBe(false);
    await expect(notice).toHaveCount(0);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
