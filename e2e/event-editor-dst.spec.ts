import { expect, test } from "@playwright/test";
import type { CalendarEventItem } from "../main/shared-types";
import { launchDemo } from "./fixtures";

test("event editor rejects missing local times and saves the corrected range", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    const event: CalendarEventItem = {
      id: "spring-forward",
      title: "Spring-forward meeting",
      start: "2027-03-14T09:00:00.000Z",
      end: "2027-03-14T11:00:00.000Z",
      allDay: false,
      location: null,
      description: null,
      htmlLink: null,
      meetLink: null,
      calendarId: "fixture",
      calendarName: "Test calendar",
      calendarColor: "#4879d0",
      attendees: [],
    };
    const session = await page.context().newCDPSession(page);
    await session.send("Emulation.setTimezoneOverride", { timezoneId: "America/Los_Angeles" });
    await page.clock.setFixedTime(new Date("2027-03-14T18:00:00.000Z"));
    await app.evaluate(({ BrowserWindow, ipcMain }, event) => {
      // Keep the main process in demo mode; enable editing only against this fixture.
      const fixture = globalThis as typeof globalThis & { eventUpdates: unknown[] };
      fixture.eventUpdates = [];
      ipcMain.removeHandler("app:isDemo");
      ipcMain.handle("app:isDemo", () => false);
      ipcMain.removeHandler("calendar:listRange");
      ipcMain.handle("calendar:listRange", () => ({ state: "ok", items: [event] }));
      ipcMain.removeHandler("calendar:getForEditing");
      ipcMain.handle("calendar:getForEditing", () => event);
      ipcMain.removeHandler("calendar:update");
      ipcMain.handle("calendar:update", (_sender, update) => {
        fixture.eventUpdates.push(update);
        return { ...event, ...update };
      });
      BrowserWindow.getAllWindows()[0].setContentSize(1120, 820);
    }, event);
    const updates = () =>
      app.evaluate(
        () => (globalThis as typeof globalThis & { eventUpdates: unknown[] }).eventUpdates,
      );
    await page.reload();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByText("Calendar", { exact: true })
      .click();
    await page.getByRole("radio", { name: "Month", exact: true }).click();
    await page
      .locator('[data-month-date="2027-03-14"]')
      .getByRole("button", { name: new RegExp(event.title) })
      .click();
    const detail = page.getByRole("dialog", { name: event.title, exact: true });
    await detail.getByRole("button", { name: "Edit", exact: true }).click();

    const editor = page.getByRole("dialog", { name: "Edit event", exact: true });
    const start = editor.getByLabel("Start", { exact: true });
    const end = editor.getByLabel("End", { exact: true });
    const save = editor.getByRole("button", { name: "Save", exact: true });
    const missing = editor.getByText("This time does not exist in your local time zone.");
    await expect(start).toHaveValue("2027-03-14T01:00");
    await expect(end).toHaveValue("2027-03-14T04:00");
    await expect(save).toBeEnabled();

    await start.fill("2027-03-14T02:30");
    for (const theme of ["light", "dark"] as const) {
      await app.evaluate(({ nativeTheme }, theme) => {
        nativeTheme.themeSource = theme;
      }, theme);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await expect(start).toHaveAttribute("aria-invalid", "true");
      await expect(missing).toBeVisible();
      await expect(save).toBeDisabled();
      await page.mouse.move(0, 0);
      await page.screenshot({
        path: testInfo.outputPath(`after-${theme}.png`),
        animations: "disabled",
      });
    }
    await start.fill("2027-03-14T01:00");
    await end.fill("2027-03-14T02:30");
    await expect(end).toHaveAttribute("aria-invalid", "true");
    await expect(missing).toBeVisible();
    await expect(save).toBeDisabled();
    expect(await updates()).toEqual([]);

    await start.fill("2027-03-14T03:30");
    await end.fill("2027-03-14T04:00");
    await expect(missing).not.toBeVisible();
    await expect(save).toBeEnabled();
    await page.mouse.move(0, 0);
    await page.screenshot({
      path: testInfo.outputPath("corrected-dark.png"),
      animations: "disabled",
    });
    await save.click();
    await expect.poll(updates).toMatchObject([
      {
        start: "2027-03-14T10:30:00.000Z",
        end: "2027-03-14T11:00:00.000Z",
        timesChanged: true,
        timeZone: "America/Los_Angeles",
      },
    ]);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
