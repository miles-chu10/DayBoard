import { expect, test, type ElectronApplication, type Locator, type Page } from "@playwright/test";
import type { CalendarEventItem } from "../main/shared-types";
import { addDays, formatTimeOfDay, toISODate } from "../renderer/lib/dates";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { launchDemo, waitForWindowReady, waitUntilClearOfMidnight } from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };
type HitTest = typeof globalThis & {
  document: {
    elementFromPoint(x: number, y: number): { getAttribute(name: string): string } | null;
  };
};

async function navigate(page: Page, title: string) {
  const button = page
    .getByRole("button")
    .filter({ has: page.getByText(title, { exact: true }) })
    .first();
  await button.click();
  await expect(button).toHaveAttribute("aria-current", "page");
}

async function resize(app: ElectronApplication, width: number, height: number) {
  await app.evaluate(
    ({ BrowserWindow }, size) => {
      const window = BrowserWindow.getAllWindows().find(
        (window) => !/settings-window/.test(window.webContents.getURL()),
      );
      if (!window) throw new Error("Missing main window");
      window.setContentSize(size.width, size.height);
    },
    { width, height },
  );
}

test("Agenda date navigation preserves search, keyboard order and saved source filters", async () => {
  const demo = await launchDemo();
  let relaunched: Awaited<ReturnType<typeof launchDemo>> | undefined;
  try {
    const page = demo.page;
    // DayBoard opens on Home; the Agenda has its own view.
    await navigate(page, "Agenda");
    const heading = page.locator("[data-agenda-range]");
    const search = page.getByRole("textbox", { name: "Search agenda" });
    const today = page.getByRole("button", { name: "Today", exact: true });
    const previous = page.getByRole("button", {
      name: "Previous date",
      exact: true,
    });
    const next = page.getByRole("button", { name: "Next date", exact: true });
    await expect(heading).toBeVisible();
    await expect(page.getByRole("radio", { name: "Day", exact: true })).toBeChecked();
    const initial = await heading.textContent();
    await today.focus();
    await page.keyboard.press("Shift+Tab");
    await expect(previous).toBeFocused();
    await today.focus();
    await page.keyboard.press("Tab");
    await expect(next).toBeFocused();
    await next.press("Enter");
    await expect(heading).not.toHaveText(initial!);
    await expect(heading.locator("..")).not.toContainText("due today");
    await page.keyboard.press("Tab");
    await expect(search).toBeFocused();
    await today.click();
    await expect(heading).toHaveText(initial!);

    await page.keyboard.press("Meta+f");
    await expect(search).toBeFocused();
    await search.fill("Finalize");
    await next.click();
    await expect(search).toHaveValue("Finalize");
    await today.click();
    await expect(search).toHaveValue("Finalize");
    await search.fill("");

    const mail = page.getByRole("checkbox", {
      name: "Show Gmail",
      exact: true,
    });
    await mail.focus();
    await mail.press("Space");
    await expect(mail).not.toBeChecked();
    await navigate(page, "Inbox");
    await navigate(page, "Agenda");
    await expect(mail).not.toBeChecked();

    const separator = page.getByRole("separator", {
      name: "Resize sidebar",
      exact: true,
    });
    const box = (await separator.boundingBox())!;
    const y = box.y + box.height / 2;
    // The grab area reaches past both sides of the 1px line, above the columns beside it.
    for (const x of [box.x - 3, box.x + box.width / 2, box.x + box.width + 3]) {
      const label = await page.evaluate(
        ([px, py]) =>
          (globalThis as HitTest).document.elementFromPoint(px, py)?.getAttribute("aria-label"),
        [x, y],
      );
      expect(label, `x=${x}`).toBe("Resize sidebar");
    }
    const startWidth = Number(await separator.getAttribute("aria-valuenow"));
    await page.mouse.move(box.x + box.width / 2, y);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width / 2 + 40, y);
    await page.mouse.up();
    await expect(separator).toHaveAttribute("aria-valuenow", String(startWidth + 40));
    const storedWidth = await page.evaluate(() =>
      localStorage.getItem("dayboard:split-view:productivity-shell:sidebar"),
    );
    expect(storedWidth).toBe(String(startWidth + 40));
    await demo.close(false);
    relaunched = await launchDemo(demo.profile);
    await navigate(relaunched.page, "Agenda");
    await expect(
      relaunched.page.getByRole("checkbox", {
        name: "Show Gmail",
        exact: true,
      }),
    ).not.toBeChecked();
    expect(
      await relaunched.page.evaluate(() =>
        localStorage.getItem("dayboard:split-view:productivity-shell:sidebar"),
      ),
    ).toBe(storedWidth);
    expect([...demo.errors, ...relaunched.errors]).toEqual([]);
  } finally {
    if (relaunched) await relaunched.close();
    else if (demo.app.process().exitCode === null) await demo.close();
  }
});

test("Calendar Schedule retains its mode and range while resetting the selected date", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await navigate(page, "Calendar");
    await page.getByRole("radio", { name: "Schedule", exact: true }).click();
    await expect(page.locator("[data-page-header] h1")).toHaveText("Calendar");
    await expect(page.getByRole("textbox", { name: "Search calendar", exact: true })).toBeVisible();
    const heading = page.locator("[data-agenda-range]");
    await expect(heading).toBeVisible();
    await page.getByRole("combobox", { name: "Calendar range" }).click();
    await page.getByRole("option", { name: "Today", exact: true }).click();
    const initial = await heading.textContent();
    await page.getByRole("button", { name: "Next date", exact: true }).click();
    await expect(heading).not.toHaveText(initial!);
    await expect(page.getByRole("radio", { name: "Schedule", exact: true })).toBeChecked();
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(heading).toHaveText(initial!);
    await page.getByRole("combobox", { name: "Calendar range" }).click();
    await page.getByRole("option", { name: "Next 7 days", exact: true }).click();
    await expect(heading).not.toHaveText(initial!);
    const range = await heading.textContent();
    await page.getByRole("button", { name: "Next date", exact: true }).click();
    await expect(heading).not.toHaveText(range!);
    await page.getByRole("button", { name: "Today", exact: true }).click();
    await expect(heading).toHaveText(range!);
    await expect(page.getByRole("combobox", { name: "Calendar range" })).toHaveText("Next 7 days");
    await page.screenshot({
      path: testInfo.outputPath("calendar-schedule-range.png"),
    });
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Schedule and Agenda label overnight continuations without changing the event range", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const { page } = demo;
    const now = new Date();
    now.setHours(8, 0, 0, 0);
    await page.clock.setFixedTime(now);
    await page.emulateMedia({ colorScheme: null });
    const today = toISODate(now);
    const tomorrow = addDays(today, 1);
    const thirdDay = addDays(today, 2);
    const meeting = (title: string, start: string, end: string): CalendarEventItem => ({
      id: title,
      title,
      start,
      end,
      allDay: !start.includes("T"),
      location: null,
      description: null,
      htmlLink: null,
      meetLink: null,
      calendarId: "operations",
      calendarName: "Operations",
      calendarColor: "#4879d0",
      attendees: [],
    });
    const overnight = meeting("Overnight maintenance", `${today}T23:30:00`, `${tomorrow}T01:30:00`);
    const earlier = meeting(
      "Overnight backup",
      `${addDays(today, -1)}T23:30:00`,
      `${today}T01:30:00`,
    );
    const rollout = meeting("Regional rollout", `${today}T22:00:00`, `${thirdDay}T05:00:00`);
    const midnight = meeting("Midnight check-in", `${tomorrow}T00:00:00`, `${tomorrow}T00:15:00`);
    const launch = meeting("Launch window", today, thirdDay);
    await demo.app.evaluate(
      ({ ipcMain }, items) => {
        ipcMain.removeHandler("calendar:listRange");
        ipcMain.handle("calendar:listRange", () => ({ state: "ok", items }));
      },
      [earlier, rollout, overnight, midnight, launch],
    );
    await resize(demo.app, 1120, 820);
    await navigate(page, "Calendar");
    await page.getByRole("radio", { name: "Schedule", exact: true }).click();
    for (const name of ["Show Google Tasks", "Show Apple Reminders", "Show Gmail"]) {
      const checkbox = page.getByRole("checkbox", { name, exact: true });
      await expect(checkbox).toBeChecked();
      await checkbox.click();
    }
    await page.getByRole("combobox", { name: "Calendar range" }).click();
    await page.getByRole("option", { name: "Next 3 days", exact: true }).click();

    const row = (title: string) =>
      page.locator("[data-agenda-row]").filter({ has: page.getByText(title, { exact: true }) });
    const fullRange = (event: CalendarEventItem) =>
      `${formatTimeOfDay(event.start)}–${formatTimeOfDay(event.end)}`;
    const until = `Until ${formatTimeOfDay(overnight.end)}`;
    const first = row(overnight.title).nth(0);
    const next = row(overnight.title).nth(1);
    const middle = row(rollout.title).nth(1);
    await expect(row(overnight.title)).toHaveCount(2);
    await expect(row(rollout.title)).toHaveCount(3);
    const screenshot = async (name: string) => {
      await page.mouse.move(0, 0);
      await page.screenshot({ path: testInfo.outputPath(`${name}.png`), animations: "disabled" });
    };
    for (const theme of ["light", "dark"] as const) {
      await demo.app.evaluate(({ nativeTheme }, source) => {
        nativeTheme.themeSource = source;
      }, theme);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await screenshot(`schedule-${theme}`);
    }

    await expect(first).toHaveAccessibleName(`${overnight.title}, ${fullRange(overnight)}`);
    await expect(row(midnight.title)).toHaveAccessibleName(
      `${midnight.title}, ${fullRange(midnight)}`,
    );
    await expect(row(launch.title)).toHaveCount(2);
    for (const item of await row(launch.title).all()) {
      await expect(item).toHaveAccessibleName(`${launch.title}, All day`);
    }

    await next.click();
    const dialog = page.getByRole("dialog", { name: overnight.title });
    await expect(dialog).toContainText(
      `${formatTimeOfDay(overnight.start)} – ${formatTimeOfDay(overnight.end)}`,
    );
    await screenshot("event-details");
    await dialog.getByRole("button", { name: "Done", exact: true }).click();
    const search = page.getByRole("textbox", { name: "Search calendar" });
    await search.fill(overnight.title);
    await expect(row(overnight.title)).toHaveCount(1);
    await expect(row(overnight.title)).toHaveAccessibleName(
      `${overnight.title}, ${fullRange(overnight)}`,
    );
    await expect(
      row(overnight.title).getByText(fullRange(overnight), { exact: true }),
    ).toBeVisible();
    await screenshot("schedule-search");
    await search.clear();

    await expect.soft(next).toHaveAccessibleName(`${overnight.title}, ${until}`);
    await expect.soft(next.getByText(until, { exact: true })).toBeVisible();
    await expect.soft(middle).toHaveAccessibleName(`${rollout.title}, Continues`);
    await expect.soft(middle.getByText("Continues", { exact: true })).toBeVisible();
    await expect
      .soft(row(rollout.title).last())
      .toHaveAccessibleName(`${rollout.title}, Until ${formatTimeOfDay(rollout.end)}`);
    // Exercise the row's container-query variant independently of the shell's minimum width.
    const narrow = await page.addStyleTag({
      content: "[data-detail-anchor]:has(> [data-agenda-row]) { max-width: 20rem; }",
    });
    await expect(first.getByText(formatTimeOfDay(overnight.start), { exact: true })).toBeVisible();
    await expect.soft(next.getByText(until, { exact: true })).toBeVisible();
    await expect.soft(middle.getByText("Continues", { exact: true })).toBeVisible();
    await search.fill(overnight.title);
    await expect(row(overnight.title)).toHaveCount(1);
    await expect(
      row(overnight.title).getByText(fullRange(overnight), { exact: true }),
    ).toBeVisible();
    await search.clear();
    await narrow.evaluate((style) => style.remove());

    await navigate(page, "Agenda");
    await page.getByRole("radio", { name: "Next 7 days", exact: true }).click();
    await expect(row(overnight.title)).toHaveCount(2);
    await expect.soft(next).toHaveAccessibleName(`${overnight.title}, ${until}`);
    await page.getByRole("button", { name: /^Earlier\b/ }).click();
    await expect.soft(row(earlier.title)).toHaveAccessibleName(`${earlier.title}, ${until}`);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Agenda stays usable in light/dark and default/compact at the minimum window with details", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    // Default media emulation masks Electron's native appearance changes.
    await page.emulateMedia({ colorScheme: null });
    await navigate(page, "Agenda");
    await page.getByRole("button", { name: "Settings", exact: true }).click();
    await expect
      .poll(() => demo.app.windows().find((window) => /settings-window/.test(window.url())))
      .toBeTruthy();
    const settings = demo.app.windows().find((window) => /settings-window/.test(window.url()))!;
    await settings.emulateMedia({ colorScheme: null });
    await settings.getByRole("tab", { name: "General", exact: true }).click();
    await settings.getByRole("radio", { name: "Side panel", exact: true }).click();
    // Each radio sits beside its label text, so the label is one line tall, not two.
    for (const name of ["Auto", "Default", "Side panel"]) {
      const radio = settings.getByRole("radio", { name, exact: true });
      const radioBox = await radio.boundingBox();
      const labelBox = await settings.locator("label").filter({ has: radio }).boundingBox();
      expect(labelBox!.height, name).toBeLessThan(radioBox!.height * 2);
    }

    for (const theme of ["Light", "Dark"]) {
      await settings.getByRole("radio", { name: theme, exact: true }).click();
      await expect(settings.getByRole("radio", { name: theme, exact: true })).toBeChecked();
      expect(
        await page.evaluate(() => (globalThis as AppGlobal).dayboard.nativeTheme.getInfo()),
      ).toMatchObject({
        themeSource: theme.toLowerCase(),
        shouldUseDarkColors: theme === "Dark",
      });
      await expect(page.locator("html")).toHaveClass(new RegExp(theme.toLowerCase()));
      for (const density of ["Default", "Compact"]) {
        await settings.getByRole("radio", { name: density, exact: true }).click();
        if (density === "Compact")
          await expect(page.locator("html")).toHaveClass(/density-compact/);
        else await expect(page.locator("html")).not.toHaveClass(/density-compact/);
        await resize(demo.app, 1280, 820);
        await expect(page.locator("[data-agenda-range]")).toHaveCSS("font-size", "24px");
        await page.screenshot({
          path: testInfo.outputPath(`agenda-${theme.toLowerCase()}-${density.toLowerCase()}.png`),
          animations: "disabled",
        });
        await resize(demo.app, 800, 600);
        await page
          .getByRole("group", {
            name: "Finalize launch announcement",
            exact: true,
          })
          .click();
        const details = page.getByRole("complementary", { name: "Details" });
        await expect(details).toBeVisible();
        await expect(page.getByRole("button", { name: "Today", exact: true })).toBeVisible();
        const search = page.getByRole("textbox", { name: "Search agenda" });
        await search.focus();
        await search.press("Tab");
        await expect(page.getByRole("checkbox", { name: "Show Google Tasks" })).toBeFocused();
        const viewport = page.locator("[data-radix-scroll-area-viewport]").filter({ has: search });
        await expect
          .poll(() =>
            viewport.evaluate((element) => {
              const size = element as unknown as {
                scrollWidth: number;
                clientWidth: number;
              };
              return size.scrollWidth <= size.clientWidth + 1;
            }),
          )
          .toBe(true);
        await expect(search).toBeInViewport({ ratio: 1 });
        for (const source of ["Google Tasks", "Apple Reminders", "Calendar", "Gmail"]) {
          await expect(
            page.getByRole("checkbox", { name: `Show ${source}`, exact: true }).locator(".."),
          ).toBeInViewport({ ratio: 1 });
        }
        expect(
          await page.evaluate(() => {
            const browser = globalThis as unknown as {
              document: { documentElement: { scrollWidth: number } };
              innerWidth: number;
            };
            return browser.document.documentElement.scrollWidth <= browser.innerWidth + 1;
          }),
        ).toBe(true);
        await page.screenshot({
          path: testInfo.outputPath(
            `agenda-${theme.toLowerCase()}-${density.toLowerCase()}-minimum-details.png`,
          ),
          animations: "disabled",
        });
        await details.getByRole("button", { name: "Close details", exact: true }).click();
        await expect(details).toHaveCount(0);
      }
    }
    for (let index = 0; index < 2; index++) {
      await navigate(page, "Tasks");
      await navigate(page, "Agenda");
      await page.getByRole("button", { name: "New task, reminder, or event" }).first().click();
      const capture = page.getByRole("dialog", { name: "New Item" });
      await expect(capture).toBeVisible();
      await capture.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(capture).toHaveCount(0);
    }
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Calendar Schedule shows past-day events inline without an empty state while keeping truly empty days", async () => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await navigate(page, "Calendar");
    await page.getByRole("radio", { name: "Schedule", exact: true }).click();
    await page.getByRole("combobox", { name: "Calendar range" }).click();
    await page.getByRole("option", { name: "Today", exact: true }).click();

    const previous = page.getByRole("button", { name: "Previous date", exact: true });
    const next = page.getByRole("button", { name: "Next date", exact: true });

    // Demo data has "Team offsite planning" at day -4 with no other items on that day.
    for (let index = 0; index < 4; index++) await previous.click();
    await expect(page.getByText("Team offsite planning", { exact: true })).toBeVisible();
    await expect(
      page.getByText("Nothing scheduled or due in the selected sources.", { exact: true }),
    ).toHaveCount(0);
    await expect(page.getByRole("button", { name: /^Earlier\b/ })).toHaveCount(0);

    // Day -3 has no events, tasks, or mail and still shows the empty-state hint.
    await next.click();
    await expect(
      page.getByText("Nothing scheduled or due in the selected sources.", { exact: true }),
    ).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

/** Answers every source and the account status as an install where nothing was connected. */
async function disconnectSources(demo: Awaited<ReturnType<typeof launchDemo>>, google = false) {
  await demo.app.evaluate(({ ipcMain }, connected) => {
    const answers: Record<string, unknown> = {
      "accounts:getStatus": {
        google: { connected, email: null },
        gmail: { connected: false, email: null, rejected: false },
      },
      "tasks:list": { state: "not-connected" },
      "reminders:list": { state: "no-access", access: "not-determined" },
      "calendar:list": { state: "not-connected" },
      "calendar:listRange": { state: "not-connected" },
      "mail:list": { state: "mail-not-connected" },
    };
    for (const [channel, answer] of Object.entries(answers)) {
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, () => answer);
    }
  }, google);
  await demo.page.reload();
  await waitForWindowReady(demo.page);
  await navigate(demo.page, "Agenda");
}

test("Agenda doesn't report sources nobody connected as problems", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const { page } = demo;
    await disconnectSources(demo);
    const status = page.getByRole("button", { name: "Source sync status" });
    await expect(status).toHaveText("4 sources not connected");
    await expect(page.getByText(/unavailable or incomplete/)).toHaveCount(0);
    await expect(page.getByText("Inbox is unavailable.")).toHaveCount(0);
    await expect(page.getByText(/unread in 0 loaded messages/)).toHaveCount(0);
    // Each one still says how to connect it.
    await status.click();
    const details = page.locator(`[id="${await status.getAttribute("aria-controls")}"]`);
    await expect(details.getByText("Connect Gmail", { exact: true })).toBeVisible();
    await expect(details.getByRole("button", { name: "Settings", exact: true })).toHaveCount(4);
    await page.screenshot({ path: testInfo.outputPath("agenda-nothing-connected.png") });

    // The same answer while the account is connected means its sign-in stopped working.
    await disconnectSources(demo, true);
    await expect(status).toHaveText("2 sources need attention");
    await expect(page.getByText(/unavailable or incomplete/)).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Agenda starts the day's list in the upper part of the window", async ({
  playwright: _playwright,
}, testInfo) => {
  await waitUntilClearOfMidnight();
  const demo = await launchDemo();
  try {
    const { page } = demo;
    // One meeting about to start and one just over, whatever time the test runs.
    await demo.app.evaluate(({ ipcMain }) => {
      const at = (minutes: number) => new Date(Date.now() + minutes * 60_000).toISOString();
      const meeting = (title: string, start: number, end: number) => ({
        id: title,
        title,
        start: at(start),
        end: at(end),
        allDay: false,
        location: null,
        description: null,
        htmlLink: null,
        meetLink: "https://meet.google.com/abc-defg-hij",
        calendarId: "primary",
        calendarName: "Work",
        calendarColor: "#4879d0",
        attendees: ["sam@example.com", "priya@example.com"],
      });
      ipcMain.removeHandler("calendar:listRange");
      ipcMain.handle("calendar:listRange", () => ({
        state: "ok",
        items: [meeting("Planning", 10, 40), meeting("Design review", -40, -10)],
      }));
    });
    await page.reload();
    await waitForWindowReady(page);
    await navigate(page, "Agenda");
    const day = page.getByRole("heading", { name: /^Today\b/ }).last();
    const next = page.getByRole("region", { name: "Up next meeting" });
    const ended = page.getByRole("region", { name: "Meeting that just ended" });
    await expect(next.getByRole("button", { name: "Join" })).toBeVisible();
    await expect(ended).toBeVisible();
    for (const [width, height, share] of [
      [1280, 820, 0.42],
      [800, 700, 0.55],
    ]) {
      await resize(demo.app, width, height);
      await expect
        .poll(async () => (await day.boundingBox())!.y / height, { message: `${width}x${height}` })
        .toBeLessThan(share);
      const top = async (target: Locator) => (await target.boundingBox())!.y;
      expect(await top(next)).toBeLessThan(await top(day));
      expect(await top(ended)).toBeGreaterThan(await top(day));
      await page.screenshot({ path: testInfo.outputPath(`agenda-top-${width}.png`) });
    }
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
