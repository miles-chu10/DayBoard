import { expect, test } from "@playwright/test";
import type { CalendarEventItem } from "../main/shared-types";
import { formatTimeOfDay } from "../renderer/lib/dates";
import { launchDemo } from "./fixtures";

test("Month labels timed continuations in the grid and Selected day without changing details", async () => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    const sunday = "2026-12-06";
    const monday = "2026-12-07";
    const tuesday = "2026-12-08";
    const meeting = (title: string, start: string, end: string): CalendarEventItem => ({
      id: title,
      title,
      start,
      end,
      allDay: false,
      location: null,
      description: null,
      htmlLink: null,
      meetLink: null,
      calendarId: "operations",
      calendarName: "Operations",
      calendarColor: "#4879d0",
      attendees: [],
    });
    const overnight = meeting("Maintenance", `${sunday}T23:30:00`, `${monday}T01:30:00`);
    const rollout = meeting("Rollout", `${sunday}T22:30:00`, `${tuesday}T05:30:00`);
    const standup = meeting("Standup", `${monday}T09:00:00`, `${monday}T09:15:00`);
    await page.clock.setFixedTime(new Date(`${sunday}T08:00:00`));
    await app.evaluate(
      ({ ipcMain, BrowserWindow }, events) => {
        ipcMain.removeHandler("calendar:listRange");
        ipcMain.handle("calendar:listRange", () => ({ state: "ok", items: events }));
        for (const channel of ["tasks:list", "reminders:list"]) {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, () => ({ state: "ok", items: [] }));
        }
        BrowserWindow.getAllWindows()[0].setContentSize(1580, 840);
      },
      [overnight, rollout, standup],
    );
    await page.reload();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByText("Calendar", { exact: true })
      .click();
    await page.getByRole("radio", { name: "Month", exact: true }).click();

    const month = page.getByRole("grid", { name: "Month", exact: true });
    const cell = (date: string) => month.locator(`[data-month-date="${date}"]`);
    const panel = page.getByRole("complementary", { name: "Selected day" });
    const chip = (date: string, title: string) =>
      cell(date)
        .getByRole("button")
        .filter({ has: page.getByText(title, { exact: true }) });
    const row = (title: string) =>
      panel.locator("[data-agenda-row]").filter({ has: page.getByText(title, { exact: true }) });
    const select = async (date: string) => {
      await cell(date).press("Enter");
      await expect(cell(date)).toHaveAttribute("aria-selected", "true");
    };
    const checkChip = async (date: string, title: string, label: string, time = label) => {
      const button = chip(date, title);
      await expect(button).toHaveAccessibleName(`${title}, ${label}`);
      await expect(button).toHaveAttribute("title", `${title}, ${label}`);
      await expect(button.getByText(time, { exact: true })).toBeVisible();
    };
    const checkRow = async (title: string, time: string) => {
      await expect(row(title)).toHaveAccessibleName(`${title}, ${time}`);
      await expect(row(title).getByText(time, { exact: true })).toBeVisible();
    };

    const start = formatTimeOfDay(overnight.start);
    const end = formatTimeOfDay(overnight.end);
    await select(sunday);
    await checkChip(sunday, overnight.title, start);
    await checkRow(overnight.title, `${start}–${end}`);

    await select(monday);
    await checkChip(monday, overnight.title, `Until ${end}`);
    await checkRow(overnight.title, `Until ${end}`);
    await checkChip(monday, rollout.title, "Continues");
    await checkRow(rollout.title, "Continues");
    const standupStart = formatTimeOfDay(standup.start);
    await checkChip(monday, standup.title, standupStart, standupStart.replace(/:00(?=\s)/, ""));
    await checkRow(standup.title, `${standupStart}–${formatTimeOfDay(standup.end)}`);

    await chip(monday, overnight.title).click();
    const details = page.getByRole("dialog", { name: overnight.title });
    await expect(details.getByText(`${start} – ${end}`, { exact: false })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(details).not.toBeVisible();

    await select(tuesday);
    const rolloutEnd = `Until ${formatTimeOfDay(rollout.end)}`;
    await checkChip(tuesday, rollout.title, rolloutEnd);
    await checkRow(rollout.title, rolloutEnd);

    await select(monday);
    await app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows()[0].setContentSize(1350, 840);
    });
    const narrowChip = chip(monday, overnight.title);
    await expect.poll(async () => (await narrowChip.boundingBox())!.width).toBeLessThan(112);
    expect((await narrowChip.boundingBox())!.width).toBeGreaterThan(104);
    const until = `Until ${end}`;
    await expect(narrowChip.getByText(until, { exact: true })).toBeHidden();
    await expect(narrowChip).toHaveAccessibleName(`${overnight.title}, ${until}`);
    await expect(narrowChip).toHaveAttribute("title", `${overnight.title}, ${until}`);
    const narrowTitle = narrowChip.getByText(overnight.title, { exact: true });
    await expect(narrowTitle).toBeVisible();
    expect(await narrowTitle.evaluate((title) => title.clientWidth >= title.scrollWidth)).toBe(
      true,
    );
    await checkRow(overnight.title, until);
    await checkChip(monday, standup.title, standupStart, standupStart.replace(/:00(?=\s)/, ""));
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
