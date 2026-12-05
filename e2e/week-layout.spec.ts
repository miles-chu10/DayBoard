import { expect, test } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import type { CalendarEventItem } from "../main/shared-types";
import { toISODate } from "../renderer/lib/dates";
import { createTestProfile, launchDemo } from "./fixtures";

for (const density of ["default", "compact"] as const) {
  test(`Week view keeps consecutive short meetings visible at ${density} density`, async ({
    playwright: _playwright,
  }, testInfo) => {
    const profile = await createTestProfile();
    await writeFile(
      path.join(profile, "demo-settings.json"),
      JSON.stringify({ general: { density } }),
    );
    const demo = await launchDemo(profile);
    try {
      const { page } = demo;
      const date = toISODate(new Date());
      const meeting = (
        title: string,
        start: string,
        end: string,
        color: string,
      ): CalendarEventItem => ({
        id: title,
        title,
        start: new Date(`${date}T${start}:00`).toISOString(),
        end: new Date(`${date}T${end}:00`).toISOString(),
        allDay: false,
        location: null,
        description: null,
        htmlLink: null,
        meetLink: null,
        calendarId: color,
        calendarName: "Test calendar",
        calendarColor: color,
        attendees: [],
      });
      await demo.app.evaluate(
        ({ ipcMain, BrowserWindow, nativeTheme }, items) => {
          ipcMain.removeHandler("calendar:listRange");
          ipcMain.handle("calendar:listRange", () => ({ state: "ok", items }));
          BrowserWindow.getAllWindows()[0].setContentSize(1280, 820);
          nativeTheme.themeSource = "light";
        },
        [
          meeting("Design sync", "10:00", "10:15", "#4879d0"),
          meeting("Ops sync", "10:15", "10:30", "#38a280"),
          meeting("Roadmap", "11:00", "12:00", "#ad5bc0"),
          meeting("Planning", "11:30", "12:30", "#d17729"),
          meeting("Deep work", "13:00", "14:00", "#4879d0"),
        ],
      );
      const navigation = page.getByRole("navigation", { name: "Main navigation" });
      await navigation
        .getByRole("button")
        .filter({ has: page.getByText("Calendar", { exact: true }) })
        .click();
      await page.getByRole("radio", { name: "Week", exact: true }).click();
      const grid = page.locator("[data-calendar-hours]");
      const card = (title: string) => grid.getByRole("button", { name: new RegExp(`^${title},`) });
      const bounds = async (title: string) => {
        const button = card(title);
        await expect(button).toBeInViewport();
        return (await button.boundingBox())!;
      };
      const first = await bounds("Design sync");
      const second = await bounds("Ops sync");
      const roadmap = await bounds("Roadmap");
      const planning = await bounds("Planning");
      const solo = await bounds("Deep work");
      await page.screenshot({ path: testInfo.outputPath(`week-${density}.png`) });

      const hourHeight = density === "compact" ? 36 : 48;
      expect(second.y - first.y).toBe(hourHeight / 4);
      expect(first.height).toBe(20);
      expect(second.height).toBe(20);
      expect(
        first.x + first.width - second.x,
        "horizontal overlap between the two short cards",
      ).toBeLessThanOrEqual(0);
      expect(planning.y - roadmap.y).toBe(hourHeight / 2);
      expect(roadmap.x + roadmap.width).toBeLessThanOrEqual(planning.x);
      expect(solo.width).toBeGreaterThan(roadmap.width);
      expect(solo.height).toBe(hourHeight - 2);
      expect(demo.errors).toEqual([]);
    } finally {
      await demo.close();
    }
  });
}
