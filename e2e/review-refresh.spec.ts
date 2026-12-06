import { expect, test } from "@playwright/test";
import type { ReminderItem, ReviewData, TaskItem } from "../main/shared-types";
import { addDays, toISODate } from "../renderer/lib/dates";
import { launchDemo } from "./fixtures";

type FixtureGlobal = typeof globalThis & { releaseReviewCalendar?: () => void };

test("Weekly Review refresh updates history and overdue items and waits for Calendar", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    const now = new Date();
    const yesterday = addDays(toISODate(now), -1);
    const task: TaskItem = {
      id: "overdue-task",
      listId: "work",
      listTitle: "Work",
      title: "Review project timeline",
      notes: null,
      due: yesterday,
      completed: false,
      completedAt: null,
    };
    const reminder: ReminderItem = {
      identity: "overdue-reminder",
      ref: "overdue-reminder",
      listTitle: "Personal",
      title: "Book annual checkup",
      notes: null,
      dueDate: yesterday,
      dueTime: null,
      priority: 0,
      completed: false,
      completedAt: null,
      recurring: false,
    };
    const history: ReviewData = {
      since: addDays(toISODate(now), -7),
      tasks: { state: "ok", items: [] },
      reminders: { state: "ok", items: [] },
      events: { state: "ok", items: [] },
    };

    await page.waitForLoadState("load");
    await app.evaluate(({ ipcMain, BrowserWindow }, initialHistory) => {
      for (const channel of ["tasks:list", "reminders:list", "calendar:list", "review:data"]) {
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, () =>
          channel === "review:data" ? initialHistory : { state: "ok", items: [] },
        );
      }
      BrowserWindow.getAllWindows()[0].setContentSize(1280, 820);
    }, history);
    await page.reload();
    await page
      .getByRole("navigation", { name: "Main navigation" })
      .getByRole("button", { name: "Weekly Review" })
      .click();

    const refresh = page.getByRole("button", { name: "Refresh", exact: true });
    const overdue = page.getByText("Overdue", { exact: true }).locator("../..").locator("p");
    const slipped = page
      .locator("section")
      .filter({ has: page.getByRole("heading", { name: "Slipped" }) });
    await expect(slipped.getByText("Nothing overdue. Nice work.")).toBeVisible();
    await expect(overdue).toHaveText("0");
    await expect(refresh).toBeEnabled();

    const completed = {
      ...task,
      id: "completed-task",
      title: "Send project brief",
      completed: true,
      completedAt: now.toISOString(),
    };
    // The provider answers change without any renderer cache invalidation or notification.
    await app.evaluate(
      ({ ipcMain }, next) => {
        for (const channel of ["tasks:list", "reminders:list", "calendar:list", "review:data"]) {
          ipcMain.removeHandler(channel);
        }
        ipcMain.handle("tasks:list", () => ({ state: "ok", items: [next.task] }));
        ipcMain.handle("reminders:list", () => ({ state: "ok", items: [next.reminder] }));
        ipcMain.handle("review:data", () => ({
          ...next.history,
          tasks: { state: "ok", items: [next.completed] },
        }));
        ipcMain.handle(
          "calendar:list",
          () =>
            new Promise((resolve) => {
              (globalThis as FixtureGlobal).releaseReviewCalendar = () =>
                resolve({ state: "ok", items: [] });
            }),
        );
      },
      { task, reminder, history, completed },
    );

    await refresh.click();
    try {
      await expect(page.getByText(completed.title, { exact: true })).toBeVisible();
      await expect(overdue).toHaveText("2");
      await expect(slipped.getByText(task.title, { exact: true })).toBeVisible();
      await expect(slipped.getByText(reminder.title, { exact: true })).toBeVisible();
      expect(
        await app.evaluate(() => Boolean((globalThis as FixtureGlobal).releaseReviewCalendar)),
      ).toBe(true);
      await expect(refresh).toBeDisabled();
    } finally {
      await app.evaluate(() => (globalThis as FixtureGlobal).releaseReviewCalendar?.());
      await expect(refresh).toBeEnabled();
      await page.mouse.move(0, 0);
      await page.screenshot({ path: testInfo.outputPath("weekly-review-after-refresh.png") });
    }
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
