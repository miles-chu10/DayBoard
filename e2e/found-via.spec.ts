import { expect, test, type ElectronApplication } from "@playwright/test";
import { launchDemo, waitForWindowReady } from "./fixtures";

// The real service is disabled in demo mode. Stand in only for its three IPC handlers.
function recordAnswers(app: ElectronApplication, eligible = true) {
  return app.evaluateHandle(({ ipcMain }, eligible) => {
    const state = { eligible, dismissed: false, answers: [] as unknown[], statusReads: 0 };
    for (const channel of ["foundVia:status", "foundVia:submit", "foundVia:dismiss"])
      ipcMain.removeHandler(channel);
    ipcMain.handle("foundVia:status", () => {
      state.statusReads++;
      return { show: state.eligible && !state.dismissed && state.answers.length === 0 };
    });
    ipcMain.handle("foundVia:submit", (_event, answer: unknown) => {
      state.answers.push(answer);
      return true;
    });
    ipcMain.handle("foundVia:dismiss", () => {
      state.dismissed = true;
    });
    return state;
  }, eligible);
}

test("Home rechecks eligibility across UTC midnight without a restart", async () => {
  const { app, page, close } = await launchDemo();
  try {
    const state = await recordAnswers(app, false);
    await page.clock.install({ time: new Date("2026-12-16T23:50:00Z") });
    await page.reload();
    await waitForWindowReady(page);
    await expect.poll(async () => (await state.jsonValue()).statusReads).toBeGreaterThan(0);
    const card = page.getByTestId("found-via-card");
    await expect(card).toBeHidden();
    await state.evaluate((record) => {
      record.eligible = true;
    });
    await page.clock.fastForward(11 * 60_000);
    await expect(card).toBeVisible();
    expect((await state.jsonValue()).answers).toEqual([]);
  } finally {
    await close();
  }
});

test("Home keeps Enter in the detail field local and lets you skip without sending", async () => {
  const { app, page, close } = await launchDemo();
  try {
    const state = await recordAnswers(app);
    await page.reload();
    const card = page.getByTestId("found-via-card");
    await card.getByRole("radio", { name: "YouTube" }).click();
    const detail = card.getByRole("textbox");
    await detail.fill("Calendar walkthrough");
    await detail.press("Enter");
    expect((await state.jsonValue()).answers).toEqual([]);
    await expect(detail).toHaveValue("Calendar walkthrough");

    await card.getByRole("button", { name: "Not now" }).click();
    await expect(card).toBeHidden();
    await expect.poll(async () => (await state.jsonValue()).dismissed).toBe(true);
    const { statusReads } = await state.jsonValue();
    await page.reload();
    await waitForWindowReady(page);
    await expect
      .poll(async () => (await state.jsonValue()).statusReads)
      .toBeGreaterThan(statusReads);
    await expect(card).toBeHidden();
    expect((await state.jsonValue()).answers).toEqual([]);
  } finally {
    await close();
  }
});

test("Home sends the selected answer once when the Send button is activated", async () => {
  const { app, page, close } = await launchDemo();
  try {
    const state = await recordAnswers(app);
    await page.reload();
    const card = page.getByTestId("found-via-card");
    const send = card.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await card.getByRole("radio", { name: "YouTube" }).click();
    await card.getByRole("textbox").fill("Calendar walkthrough");
    await expect(send).toBeEnabled();
    expect((await state.jsonValue()).answers).toEqual([]);
    await card.screenshot({ path: test.info().outputPath("home-question.png") });
    await send.press("Enter");
    await expect(card).toBeHidden();
    expect((await state.jsonValue()).answers).toEqual([
      { choice: "youtube", detail: "Calendar walkthrough" },
    ]);
  } finally {
    await close();
  }
});
