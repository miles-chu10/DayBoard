import { expect, test, type Page } from "@playwright/test";
import type {
  AccountsStatus,
  AppSettings,
  CalendarEventItem,
  SourceResult,
} from "../main/shared-types";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { launchDemo, waitForWindowReady } from "./fixtures";

type PlannerFixture = typeof globalThis & {
  plannerCalls: string[];
  releaseAvailability?: () => void;
};

const taskTitle = "Prep slides for roadmap sync";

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

test("task details defer availability until Plan and preserve overlap handling", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    await demo.app.evaluate(({ ipcMain }) => {
      const fixture = globalThis as PlannerFixture;
      fixture.plannerCalls = [];
      ipcMain.removeHandler("calendar:listRange");
      ipcMain.handle("calendar:listRange", async (_event, { startDate, days }) => {
        if (days !== 1) return { state: "ok", items: [], coverage: { complete: true, loaded: 0 } };
        fixture.plannerCalls.push(`range:${startDate}`);
        if (!fixture.releaseAvailability)
          await new Promise<void>((resolve) => (fixture.releaseAvailability = resolve));
        const items: CalendarEventItem[] = [
          {
            id: "roadmap-sync",
            title: "Roadmap sync",
            start: new Date(`${startDate}T09:30:00`).toISOString(),
            end: new Date(`${startDate}T10:30:00`).toISOString(),
            allDay: false,
            location: null,
            description: null,
            htmlLink: null,
            meetLink: null,
            calendarId: "fixture",
            calendarName: "Demo calendar",
            calendarColor: null,
            attendees: [],
          },
        ];
        return { state: "ok", items, coverage: { complete: true, loaded: items.length } };
      });
      ipcMain.removeHandler("agenda:createBlock");
      ipcMain.handle("agenda:createBlock", () => {
        fixture.plannerCalls.push("create");
        throw new Error("That time overlaps “New meeting”. Choose another time.");
      });
    });
    const calls = () => demo.app.evaluate(() => (globalThis as PlannerFixture).plannerCalls);
    const dialog = await openTask(demo.page);
    expect(await calls()).toEqual([]);
    const plan = dialog.getByRole("button", { name: "Plan", exact: true });
    await expect(plan).toBeEnabled();
    await plan.click();
    await expect(dialog.getByText("Loading calendar availability…")).toBeVisible();
    const date = await dialog.getByLabel("Calendar block date").inputValue();
    await expect.poll(calls).toEqual([`range:${date}`]);
    await demo.page.screenshot({ path: testInfo.outputPath("plan-loading.png") });

    await demo.app.evaluate(() => (globalThis as PlannerFixture).releaseAvailability!());
    const slot = dialog.getByRole("button", { name: "10:30 AM", exact: true });
    await expect(slot).toBeVisible();
    await expect(dialog.getByRole("button", { name: "9:30 AM", exact: true })).toHaveCount(0);
    await expect(dialog.getByText("Loading calendar availability…")).toHaveCount(0);
    await slot.scrollIntoViewIfNeeded();
    await demo.page.screenshot({ path: testInfo.outputPath("plan-availability.png") });
    await slot.click();
    await dialog.getByRole("button", { name: "Create calendar block", exact: true }).click();
    const conflict = dialog.getByText("That time overlaps “New meeting”. Choose another time.");
    await expect(conflict).toBeVisible();
    expect(await calls()).toEqual([`range:${date}`, `range:${date}`, "create"]);
    await conflict.scrollIntoViewIfNeeded();
    await demo.page.screenshot({ path: testInfo.outputPath("plan-conflict.png") });
  } finally {
    await demo.close();
  }
});

test("Plan displays incomplete and failed availability without offering slots", async () => {
  const demo = await launchDemo();
  try {
    await demo.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("calendar:listRange");
      let firstDate: string | undefined;
      ipcMain.handle(
        "calendar:listRange",
        (_event, { startDate, days }): SourceResult<CalendarEventItem> => {
          if (days === 1) {
            firstDate ??= startDate;
            if (startDate !== firstDate) throw new Error("Synthetic availability error");
          }
          return { state: "ok", items: [], coverage: { complete: false, loaded: 0 } };
        },
      );
    });
    const dialog = await openTask(demo.page);
    await dialog.getByRole("button", { name: "Plan", exact: true }).click();
    await expect(
      dialog.getByText("Calendar availability is incomplete, so scheduling is unavailable."),
    ).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeDisabled();
    await expect(dialog.getByRole("button", { name: /[\d:]+ [AP]M/ })).toHaveCount(0);

    await dialog.getByLabel("Calendar block date").fill("2099-01-01");
    await expect(dialog.getByText(/Synthetic availability error/)).toBeVisible();
    await expect(dialog.getByRole("combobox")).toBeDisabled();
    await expect(dialog.getByRole("button", { name: /[\d:]+ [AP]M/ })).toHaveCount(0);
  } finally {
    await demo.close();
  }
});

test("Plan is unavailable when Calendar is disabled", async () => {
  const demo = await launchDemo();
  try {
    const settings = await demo.page.evaluate(() =>
      (
        globalThis as typeof globalThis & { dayboard: DayboardBridge }
      ).dayboard.ipc.invoke<AppSettings>("settings:get"),
    );
    settings.sources.calendar.enabled = false;
    await demo.app.evaluate(({ ipcMain }, settings) => {
      ipcMain.removeHandler("settings:get");
      ipcMain.handle("settings:get", () => settings);
    }, settings);
    await demo.page.waitForLoadState("load");
    await demo.page.reload();
    await waitForWindowReady(demo.page);
    const dialog = await openTask(demo.page);
    await expect(dialog.getByRole("button", { name: "Plan", exact: true })).toBeDisabled();
    await expect(dialog.getByText("Calendar is turned off in Settings.")).toBeVisible();
    await expect(dialog.getByLabel("Calendar block date")).toHaveCount(0);
  } finally {
    await demo.close();
  }
});

test("Plan previews the calendar chosen for new events", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const [settings, accounts] = await demo.page.evaluate(() => {
      const { ipc } = (globalThis as typeof globalThis & { dayboard: DayboardBridge }).dayboard;
      return Promise.all([
        ipc.invoke<AppSettings>("settings:get"),
        ipc.invoke<AccountsStatus>("accounts:getStatus"),
      ]);
    });
    const preview = async (name: string, newEvents: string) => {
      await demo.app.evaluate(
        ({ ipcMain }, state) => {
          const replace = (channel: string, value: unknown) => {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, () => value);
          };
          replace("settings:get", state.settings);
          replace("accounts:getStatus", state.accounts);
          replace("calendar:listRange", {
            state: "ok",
            items: [],
            coverage: { complete: true, loaded: 0 },
          });
          replace("calendar:listMacCalendars", {
            access: "full-access",
            calendars: [
              {
                id: "apple:home",
                name: "Home",
                color: null,
                account: "iCloud",
                writable: true,
                defaultVisible: true,
                google: false,
              },
            ],
          });
        },
        {
          settings: { ...settings, calendar: { ...settings.calendar, newEvents } },
          accounts: {
            ...accounts,
            calendar: "full-access",
          },
        },
      );
      await demo.page.reload();
      await waitForWindowReady(demo.page);
      const dialog = await openTask(demo.page);
      await dialog.getByRole("button", { name: "Plan", exact: true }).click();
      await dialog.getByLabel("Calendar block date").fill("2099-01-01");
      await dialog.getByRole("button", { name: "10:30 AM", exact: true }).click();
      const create = dialog.getByRole("button", { name: "Create calendar block", exact: true });
      await create.scrollIntoViewIfNeeded();
      return {
        dialog,
        create,
        shot: () => demo.page.screenshot({ path: testInfo.outputPath(name) }),
      };
    };

    const google = await preview("plan-google.png", "");
    await expect(
      google.dialog.getByText(/creates a new block on your primary Google Calendar for/),
    ).toBeVisible();
    await google.shot();

    const home = await preview("plan-home.png", "apple:home");
    const homeText = home.dialog.getByText(/creates a new block on your “Home” calendar for/);
    await expect(homeText).toBeVisible();
    await expect(home.create).toBeEnabled();
    await homeText.scrollIntoViewIfNeeded();
    await home.shot();

    const gone = await preview("plan-gone.png", "apple:gone");
    const problem = gone.dialog.getByText(/chosen for new events is no longer available/);
    await expect(problem).toBeVisible();
    await expect(gone.create).toBeDisabled();
    await problem.scrollIntoViewIfNeeded();
    await gone.shot();
  } finally {
    await demo.close();
  }
});
