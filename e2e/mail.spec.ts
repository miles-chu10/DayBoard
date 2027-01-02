import { expect, test, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { createTestProfile, launchDemo } from "./fixtures";

function sidebarItem(page: Page, title: string) {
  return page
    .getByRole("button")
    .filter({ has: page.getByText(title, { exact: true }) })
    .first();
}

async function openInbox(page: Page) {
  await sidebarItem(page, "Inbox").click();
  await expect(sidebarItem(page, "Inbox")).toHaveAttribute("aria-current", "page");
}

type DraftPayload = { id: string; body: string };
type DraftFixture = typeof globalThis & { replyDraftCalls: DraftPayload[] };

for (const theme of ["light", "dark"] as const) {
  test(`Reply saves unchanged text only once and can retry a failed save (${theme})`, async ({
    playwright: _playwright,
  }, testInfo) => {
    const { app, page, errors, close } = await launchDemo();
    try {
      const firstDraft = { id: "m1", body: "The final copy looks good." };
      const editedDraft = { ...firstDraft, body: "The final copy is approved." };
      await app.evaluate(
        ({ BrowserWindow, ipcMain, nativeTheme }, { theme, editedDraft }) => {
          nativeTheme.themeSource = theme;
          BrowserWindow.getAllWindows()[0].setContentSize(1200, 800);
          const calls: DraftPayload[] = [];
          (globalThis as DraftFixture).replyDraftCalls = calls;
          let failEditedSave = true;
          ipcMain.removeHandler("mail:createDraft");
          ipcMain.handle("mail:createDraft", (_event, payload: DraftPayload) => {
            calls.push(payload);
            if (payload.body === editedDraft.body && failEditedSave) {
              failEditedSave = false;
              throw new Error("Draft service unavailable");
            }
          });
        },
        { theme, editedDraft },
      );
      const calls = () => app.evaluate(() => (globalThis as DraftFixture).replyDraftCalls);
      const screenshot = (state: string) =>
        page.screenshot({
          path: testInfo.outputPath(`reply-draft-${theme}-${state}.png`),
          animations: "disabled",
        });

      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      await openInbox(page);
      const openReply = () =>
        page
          .getByRole("button", { name: "Open email from Priya Shah", exact: true })
          .getByRole("button", { name: "Reply", exact: true })
          .click();
      await openReply();
      const dialog = page.getByRole("dialog", { name: "Reply to Priya Shah" });
      const editor = dialog.getByRole("textbox", { name: "Your reply" });
      const save = dialog.getByRole("button", { name: "Save Draft" });
      const send = dialog.getByRole("button", { name: "Send", exact: true });
      await expect(dialog).toBeVisible();
      await expect(dialog.getByText("Loading message…")).toBeHidden();
      await screenshot("empty");
      await expect.soft(save).toBeDisabled();
      await editor.fill("   ");
      await expect.soft(save).toBeDisabled();
      expect(await calls()).toEqual([]);

      await editor.fill(firstDraft.body);
      await save.click();
      await expect(page.getByText("Draft saved in Gmail", { exact: true })).toBeVisible();
      expect(await calls()).toEqual([firstDraft]);
      await expect(send).toBeEnabled();
      await screenshot("saved");
      await save.evaluate((button) => (button as unknown as { click(): void }).click());
      await expect.soft(save).toBeDisabled();
      expect.soft(await calls(), "IPC calls after a second click").toEqual([firstDraft]);
      await editor.fill(`  ${firstDraft.body}  `);
      await expect.soft(save).toBeDisabled();

      await editor.fill(editedDraft.body);
      await save.click();
      await expect(
        page.getByText(/Couldn't save draft: .*Draft service unavailable/),
      ).toBeVisible();
      await expect(editor).toHaveValue(editedDraft.body);
      await expect(save).toBeEnabled();
      const beforeRetry = await calls();
      expect(beforeRetry.at(-1)).toEqual(editedDraft);
      await save.click();
      await expect.poll(calls).toEqual([...beforeRetry, editedDraft]);
      await expect.soft(save).toBeDisabled();
      await expect(send).toBeEnabled();

      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toBeHidden();
      await openReply();
      await expect(editor).toHaveValue("");
      await editor.fill(editedDraft.body);
      await expect(save).toBeEnabled();
      expect(errors).toEqual([]);
    } finally {
      await close();
    }
  });
}

test("archiving a Home-opened email from its Inbox row closes the detail", async () => {
  const profile = await createTestProfile();
  await writeFile(
    path.join(profile, "demo-settings.json"),
    JSON.stringify({ general: { detailView: "sidebar" } }),
  );
  const { app, page, close } = await launchDemo(profile);
  try {
    await app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("mail:archive");
      ipcMain.handle("mail:archive", (_event, { id }) => {
        if (id !== "m6") throw new Error("Expected to archive Sam's email");
      });
    });

    await page
      .getByRole("region", { name: "Needs you" })
      .getByRole("button", { name: /^Sam Patel: Lunch today\?/ })
      .click();
    const detail = page.getByRole("region", { name: "Lunch today? details" });
    await expect(detail).toContainText("Still good for 12:30?");

    const row = page.getByRole("button", { name: "Open email from Sam Patel" });
    await row.getByRole("button", { name: "Archive", exact: true }).click();
    await expect(row).toHaveCount(0);
    await expect(detail.or(page.getByText("Loading email…", { exact: true }))).toHaveCount(0);
  } finally {
    await close();
  }
});

test("Inbox shows triage chips and a summary card; E marks done, J and K move", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await openInbox(page);
    const priya = page.getByRole("button", {
      name: "Open email from Priya Shah",
    });
    await expect(priya).toContainText("Final-copy decision requested");

    // J and K move between emails; Enter opens the focused one.
    await page.locator("body").click({ position: { x: 700, y: 20 } });
    await page.keyboard.press("j");
    await expect(priya).toBeFocused();
    await page.keyboard.press("j");
    await expect(page.getByRole("button", { name: "Open email from Jordan Lee" })).toBeFocused();
    await page.keyboard.press("k");
    await expect(priya).toBeFocused();
    await page.keyboard.press("Enter");

    const detail = page.getByRole("dialog", {
      name: "Launch announcement — final copy?",
    });
    await expect(detail).toBeVisible();
    const summary = detail.getByRole("region", { name: "Summary" });
    await expect(summary).toContainText("Needs Reply");
    await expect(summary).toContainText("Final-copy decision requested");
    await page.waitForTimeout(250);
    await page.screenshot({ path: testInfo.outputPath("mail-summary.png") });

    // Demo mode refuses to change Gmail, so E reports the refusal and keeps the email.
    await page.keyboard.press("e");
    await expect(page.getByText(/Couldn't archive/)).toBeVisible();
    await expect(detail).toBeVisible();

    // R replies; the reply sends (with Undo) or saves a draft.
    await page.keyboard.press("r");
    await expect(detail).toHaveCount(0);
    const reply = page.getByRole("dialog", { name: "Reply to Priya Shah" });
    await expect(reply).toBeVisible();
    await expect(reply.getByRole("button", { name: "Save Draft" })).toBeVisible();
    const send = reply.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await reply.getByRole("textbox", { name: "Your reply" }).fill("Looks good to me.");
    await send.click();
    await expect(page.getByText(/Couldn't send: .*demo mode/)).toBeVisible();
    await expect(reply).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("C and ⌘K open a new email that checks its recipients and keeps the text", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await openInbox(page);
    await page.locator("body").click({ position: { x: 700, y: 20 } });
    await page.keyboard.press("c");
    const compose = page.getByRole("dialog", { name: "New Email" });
    await expect(compose).toBeVisible();
    await expect(compose.getByRole("textbox", { name: "To" })).toBeFocused();
    const send = compose.getByRole("button", { name: "Send", exact: true });
    await expect(send).toBeDisabled();
    await compose.getByRole("textbox", { name: "To" }).fill("sam@example.com");
    await compose.getByRole("textbox", { name: "Subject" }).fill("Lunch");
    await compose.getByRole("textbox", { name: "Message" }).fill("Thursday works.");
    await page.screenshot({ path: testInfo.outputPath("compose.png") });
    // ⌘↩ sends; demo mode refuses and the message stays for editing.
    await page.keyboard.press("Meta+Enter");
    await expect(compose.getByRole("alert")).toContainText("demo mode");
    await expect(compose.getByRole("textbox", { name: "Message" })).toHaveValue("Thursday works.");
    await page.keyboard.press("Escape");
    await expect(compose).toHaveCount(0);

    // The command menu offers it from anywhere.
    await sidebarItem(page, "Home").click();
    await page.keyboard.press("Meta+K");
    await page.keyboard.type("new email");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "New Email" })).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Remind me if no reply lists the email as waiting; S opens Snooze", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await openInbox(page);
    await page.getByRole("button", { name: "Open email from Sam Patel" }).click();
    const detail = page.getByRole("dialog", { name: "Lunch today?" });
    await expect(detail).toBeVisible();

    // S opens the snooze choices; demo mode refuses to move the email.
    await page.keyboard.press("s");
    const snoozeMenu = page.getByRole("menu");
    await expect(snoozeMenu.getByRole("menuitem", { name: /^Tomorrow/ })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("snooze-menu.png") });
    await snoozeMenu.getByRole("menuitem", { name: /^Tomorrow/ }).click();
    await expect(page.getByText(/Couldn't snooze: .*demo mode/)).toBeVisible();

    // Follow-ups stay on this Mac, so they work in demo mode.
    await detail.getByRole("button", { name: "Remind me" }).click();
    await page.getByRole("menuitem", { name: /^3 days/ }).click();
    await expect(
      page.getByText("DayBoard will remind you if nobody replies in 3 days"),
    ).toBeVisible();
    await expect(detail.getByRole("button", { name: "Waiting for reply · Cancel" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toHaveCount(0);

    const waiting = page.getByRole("region", { name: "Waiting for reply" });
    await expect(waiting).toContainText("Lunch today?");
    await waiting.getByRole("button", { name: "Stop waiting on Lunch today?" }).click();
    await expect(waiting).toHaveCount(0);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Subscriptions lists newsletters with open rates and offers to unsubscribe", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await openInbox(page);
    await page.getByRole("button", { name: "Subscriptions" }).click();
    const dialog = page.getByRole("dialog", { name: "Subscriptions" });
    const senders = dialog.getByRole("list", { name: "Senders" });
    await expect(senders.getByRole("listitem")).toHaveCount(3);
    await expect(senders.getByRole("listitem").first()).toContainText("Design Weekly");
    await expect(senders.getByRole("listitem").first()).toContainText("3 of 12 opened");
    await page.screenshot({ path: testInfo.outputPath("subscriptions.png") });

    await dialog.getByRole("textbox", { name: "Search subscriptions" }).fill("launch");
    await expect(senders.getByRole("listitem")).toHaveCount(1);
    await expect(senders).toContainText("0 of 8 opened");

    // Demo mode never contacts a sender.
    await dialog.getByRole("button", { name: "Unsubscribe from Launch Notes" }).click();
    await expect(
      page.getByText(/Couldn't unsubscribe from Launch Notes: .*demo mode/),
    ).toBeVisible();
    await expect(senders.getByRole("listitem")).toHaveCount(1);
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);

    await page.keyboard.press("Meta+K");
    await page.keyboard.type("subscriptions");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: "Subscriptions" })).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Inbox rows are one line; the selected row shows its preview and hover swaps the time for actions", async ({
  playwright: _playwright,
}, testInfo) => {
  const profile = await createTestProfile();
  await writeFile(
    path.join(profile, "demo-settings.json"),
    JSON.stringify({ general: { detailView: "inline" } }),
  );
  const demo = await launchDemo(profile);
  try {
    const page = demo.page;
    await openInbox(page);
    const priya = page.getByRole("button", { name: "Open email from Priya Shah", exact: true });
    const jordan = page.getByRole("button", { name: "Open email from Jordan Lee", exact: true });
    await expect(priya).toContainText("Launch announcement — final copy?");
    await expect(priya).toContainText("Needs Reply: Final-copy decision requested");
    await expect(priya).not.toContainText("Hey Alex, I made a few edits");
    const restHeight = (await jordan.boundingBox())!.height;
    expect(restHeight).toBeLessThan(48);

    // At rest the row shows the time; hovering or focusing it shows the actions in the same cell.
    await page.mouse.move(5, 5);
    const reply = jordan.getByRole("button", { name: "Reply", exact: true });
    const actions = reply.locator("xpath=..");
    await expect(actions).toHaveCSS("opacity", "0");
    await jordan.hover();
    await expect(actions).toHaveCSS("opacity", "1");
    expect((await jordan.boundingBox())!.height).toBe(restHeight);
    await page.mouse.move(5, 5);
    await jordan.focus();
    await expect(actions).toHaveCSS("opacity", "1");

    // Selecting a row brings its preview back and keeps its actions showing.
    await priya.click();
    await expect(priya).toHaveAttribute("aria-expanded", "true");
    await expect(priya).toContainText("Hey Alex, I made a few edits");
    await page.mouse.move(5, 5);
    await expect(
      priya.getByRole("button", { name: "Archive", exact: true }).locator("xpath=.."),
    ).toHaveCSS("opacity", "1");
    await page.screenshot({ path: testInfo.outputPath("inbox-one-line.png") });
  } finally {
    await demo.close();
  }
});

test("Inbox rows setting With preview keeps the three-line rows", async ({
  playwright: _playwright,
}, testInfo) => {
  const profile = await createTestProfile();
  await writeFile(
    path.join(profile, "demo-settings.json"),
    JSON.stringify({ general: { mailRows: "preview" } }),
  );
  const demo = await launchDemo(profile);
  try {
    const page = demo.page;
    await openInbox(page);
    const priya = page.getByRole("button", { name: "Open email from Priya Shah", exact: true });
    await expect(priya).toContainText("Hey Alex, I made a few edits");
    await expect(priya.getByText("Needs Reply", { exact: true })).toBeVisible();
    await expect(priya.getByRole("button", { name: "Archive", exact: true })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("inbox-with-preview.png") });
  } finally {
    await demo.close();
  }
});

test("Mail side panel stacks the summary action below the reason instead of squeezing it", async () => {
  const profile = await createTestProfile();
  await writeFile(
    path.join(profile, "demo-settings.json"),
    JSON.stringify({ general: { detailView: "sidebar" } }),
  );
  const demo = await launchDemo(profile);
  try {
    const page = demo.page;
    await openInbox(page);
    await page.getByRole("button", { name: "Open email from Priya Shah", exact: true }).click();
    const panel = page.getByRole("complementary", { name: "Email details" });
    const summary = panel.getByRole("region", { name: "Summary" });
    const reason = summary.getByText("Final-copy decision requested", { exact: true });
    const markDone = summary.getByRole("button", { name: /Mark done/ });
    await expect(reason).toBeVisible();
    await expect(markDone).toBeVisible();
    expect((await reason.boundingBox())!.width).toBeGreaterThanOrEqual(150);

    // The pane opens wide enough for both side by side, so narrow it to 280 px.
    const separator = page.getByRole("separator", { name: "Resize details" });
    await separator.focus();
    for (const key of ["Home", "Shift+ArrowLeft", "ArrowLeft"]) await page.keyboard.press(key);
    await expect(separator).toHaveAttribute("aria-valuenow", "280");

    const reasonBox = (await reason.boundingBox())!;
    const buttonBox = (await markDone.boundingBox())!;
    expect(reasonBox.width).toBeGreaterThanOrEqual(150);
    expect(buttonBox.y).toBeGreaterThanOrEqual(reasonBox.y + reasonBox.height - 2);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
