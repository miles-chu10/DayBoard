import { expect, test } from "@playwright/test";
import type { CalendarEventItem } from "../main/shared-types";
import { addDays, toISODate } from "../renderer/lib/dates";
import { launchDemo } from "./fixtures";

test("Calendar detail and editor preserve Apple text and render Google HTML as plain text", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    const today = toISODate(new Date());
    const appleText = "Keep literal <draft> &amp; text";
    const googleText = "Planning & review\nBring notes";
    const event = (
      provider: "apple" | "google",
      title: string,
      description: string,
    ): CalendarEventItem => ({
      provider,
      id: provider,
      title,
      description,
      start: today,
      end: addDays(today, 1),
      allDay: true,
      location: null,
      htmlLink: null,
      meetLink: null,
      calendarId: provider,
      calendarName: provider === "apple" ? "iCloud Calendar" : "Google Calendar",
      calendarColor: "#4879d0",
      attendees: [],
    });
    const apple = event("apple", "iCloud planning", appleText);
    const google = event(
      "google",
      "Google planning",
      "<p>Planning &amp; review</p><p>Bring notes</p>",
    );
    await app.evaluate(
      ({ BrowserWindow, ipcMain }, items) => {
        ipcMain.removeHandler("calendar:listRange");
        ipcMain.handle("calendar:listRange", () => ({ state: "ok", items }));
        BrowserWindow.getAllWindows()[0].setContentSize(1120, 820);
      },
      [apple, google],
    );
    const screenshot = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
    };
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button")
      .filter({ has: page.getByText("Calendar", { exact: true }) })
      .click();
    await page.getByRole("radio", { name: "Week", exact: true }).click();

    for (const theme of ["light", "dark"] as const) {
      await app.evaluate(({ nativeTheme }, source) => {
        nativeTheme.themeSource = source;
      }, theme);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      for (const [item, description] of [
        [apple, appleText],
        [google, googleText],
      ] as const) {
        await page.getByRole("button", { name: `${item.title}, all day`, exact: true }).click();
        const detail = page.getByRole("dialog", { name: item.title, exact: true });
        await expect(detail).toBeVisible();
        await screenshot(`${item.provider}-${theme}-detail`);
        expect.soft(await detail.locator(".whitespace-pre-wrap").textContent()).toBe(description);

        await detail.getByRole("button", { name: "Edit", exact: true }).click();
        const editor = page.getByRole("dialog", { name: "Edit event", exact: true });
        await expect(editor).toBeVisible();
        await screenshot(`${item.provider}-${theme}-editor`);
        const notes = editor.getByRole("textbox", { name: "Description", exact: true });
        expect.soft(await notes.inputValue()).toBe(description);
        await editor.getByRole("button", { name: "Cancel", exact: true }).click();
        await detail.getByRole("button", { name: "Done", exact: true }).click();
      }
    }
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
