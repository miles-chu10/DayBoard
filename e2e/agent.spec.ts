import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { BaseWindow, MessageBoxOptions } from "electron";
import type { Note } from "../main/shared-types";
import type { DayboardBridge } from "../shared/bridge-protocol";
import { launchDemo, launchEmptyProfile } from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

function sidebarItem(page: Page, title: string) {
  return page
    .getByRole("button")
    .filter({ has: page.getByText(title, { exact: true }) })
    .first();
}

async function navigate(page: Page, route: string) {
  const button = sidebarItem(page, route);
  await button.click();
  await expect(button).toHaveAttribute("aria-current", "page");
}

async function openSettings(app: ElectronApplication, page: Page, tab: string) {
  await page.evaluate(() => (globalThis as AppGlobal).dayboard.ipc.invoke("window:openSettings"));
  await expect
    .poll(() => app.windows().find((window) => /settings-window/.test(window.url())))
    .not.toBeUndefined();
  const settings = app.windows().find((window) => /settings-window/.test(window.url()))!;
  await settings.waitForLoadState("domcontentloaded");
  await settings.getByRole("tab", { name: tab, exact: true }).click();
  return settings;
}

test("Notes lists, creates, autosaves, reopens and deletes notes", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await expect(sidebarItem(page, "Notes").getByRole("img", { name: "2 notes" })).toBeVisible();
    await navigate(page, "Notes");
    const list = page.getByRole("list", { name: "Notes" });
    await expect(list.getByRole("button", { name: /^Launch checklist/ })).toBeVisible();
    await expect(list.getByRole("button", { name: /^1:1 topics for Jordan/ })).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("notes-list.png") });

    await page.getByRole("button", { name: "New note", exact: true }).click();
    await page
      .getByRole("textbox", { name: "Note", exact: true })
      .fill("# Offsite\n- Book the venue");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Preview" }).click();
    await expect(
      page.getByRole("region", { name: "Note preview" }).getByRole("heading", { name: "Offsite" }),
    ).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("notes-editor.png") });
    await page.getByRole("button", { name: "All notes" }).click();

    // Newest edit first, with its title taken from the first line.
    await expect(list.getByRole("button").first()).toContainText("Offsite");
    await expect(sidebarItem(page, "Notes").getByRole("img", { name: "3 notes" })).toBeVisible();
    await page.getByRole("textbox", { name: "Search notes" }).fill("venue");
    await expect(list.getByRole("button")).toHaveCount(1);
    await list.getByRole("button", { name: /^Offsite/ }).click();
    await expect(page.getByRole("textbox", { name: "Note", exact: true })).toHaveValue(
      "# Offsite\n- Book the venue",
    );

    // Typing then leaving straight away still saves.
    await page.getByRole("textbox", { name: "Note title" }).fill("Team offsite");
    await page.getByRole("button", { name: "All notes" }).click();
    await page.getByRole("textbox", { name: "Search notes" }).fill("");
    await expect(list.getByRole("button").first()).toContainText("Team offsite");

    await list.getByRole("button", { name: /^Team offsite/ }).click();
    await page.getByRole("button", { name: "Delete note" }).click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await expect(list.getByRole("button", { name: /^Team offsite/ })).toHaveCount(0);
    await expect(sidebarItem(page, "Notes").getByRole("img", { name: "2 notes" })).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

for (const theme of ["light", "dark"] as const) {
  test(`Notes keeps the open note when switching tabs in ${theme} mode`, async ({
    playwright: _playwright,
  }, testInfo) => {
    const demo = await launchDemo();
    try {
      const { app, page } = demo;
      await app.evaluate(({ nativeTheme }, source) => (nativeTheme.themeSource = source), theme);
      await navigate(page, "Notes");
      const list = page.getByRole("list", { name: "Notes" });
      await list.getByRole("button", { name: /^Launch checklist/ }).click();
      const title = page.getByRole("textbox", { name: "Note title" });
      await expect(title).toHaveValue("Launch checklist");
      await page.screenshot({ path: testInfo.outputPath("note-open.png") });

      await app.evaluate(({ Menu }) =>
        Menu.getApplicationMenu()?.getMenuItemById("new-tab")?.click(),
      );
      const tabs = page.getByRole("tablist", { name: "Tabs" });
      const homeTab = tabs.getByRole("tab", { name: "Home" });
      const notesTab = tabs.getByRole("tab", { name: "Notes" });
      await expect(homeTab).toHaveAttribute("aria-selected", "true");
      await expect(sidebarItem(page, "Home")).toHaveAttribute("aria-current", "page");
      await notesTab.click();
      await expect(notesTab).toHaveAttribute("aria-selected", "true");
      await expect(sidebarItem(page, "Notes")).toHaveAttribute("aria-current", "page");
      await page.screenshot({ path: testInfo.outputPath("notes-tab-restored.png") });
      await expect(title).toHaveValue("Launch checklist");

      await page.getByRole("button", { name: "All notes" }).click();
      await expect(list).toBeVisible();
      await homeTab.click();
      await expect(homeTab).toHaveAttribute("aria-selected", "true");
      await notesTab.click();
      await expect(notesTab).toHaveAttribute("aria-selected", "true");
      await expect(list).toBeVisible();
      expect(demo.errors).toEqual([]);
    } finally {
      await demo.close();
    }
  });
}

test("Notes keeps a newly autosaved note open when switching tabs", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    await app.evaluate(({ nativeTheme }) => (nativeTheme.themeSource = "light"));
    await navigate(page, "Notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    const title = page.getByRole("textbox", { name: "Note title" });
    const body = page.getByRole("textbox", { name: "Note", exact: true });
    await title.fill("Travel checklist");
    await body.fill("- Pack a charger\n- Confirm the train time");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(body).toBeFocused();

    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("new-tab")?.click(),
    );
    const tabs = page.getByRole("tablist", { name: "Tabs" });
    await expect(tabs.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "true");
    await expect(sidebarItem(page, "Home")).toHaveAttribute("aria-current", "page");
    const notesTab = tabs.getByRole("tab", { name: "Notes" });
    await notesTab.click();
    await expect(notesTab).toHaveAttribute("aria-selected", "true");
    await expect(sidebarItem(page, "Notes")).toHaveAttribute("aria-current", "page");
    await expect(title).toBeVisible();
    await page.screenshot({ path: testInfo.outputPath("new-note-tab-restored.png") });
    await expect(title).toHaveValue("Travel checklist");
    await expect(body).toHaveValue("- Pack a charger\n- Confirm the train time");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("A tab switch that saves a new note restores its saved editor", async () => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    await navigate(page, "Notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Note", exact: true });
    const editAt = Date.now();
    await body.fill("Saved while leaving");
    const newTabAt = await app.evaluate(({ Menu }) => {
      Menu.getApplicationMenu()?.getMenuItemById("new-tab")?.click();
      return Date.now();
    });
    expect(newTabAt - editAt).toBeLessThan(600);
    const tabs = page.getByRole("tablist", { name: "Tabs" });
    await expect(tabs.getByRole("tab", { name: "Home" })).toHaveAttribute("aria-selected", "true");
    await tabs.getByRole("tab", { name: "Notes" }).click();
    await expect(body).toHaveValue("Saved while leaving");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Clicking the active Notes tab before autosave keeps the saved note open", async () => {
  const demo = await launchDemo();
  try {
    const { app, page } = demo;
    await app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("new-tab")?.click(),
    );
    await expect(page.getByRole("tablist", { name: "Tabs" })).toBeVisible();
    await navigate(page, "Notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Note", exact: true });
    const notesTab = page
      .getByRole("tablist", { name: "Tabs" })
      .getByRole("tab", { name: "Notes" });
    await expect(notesTab).toHaveAttribute("aria-selected", "true");
    // Keep the autosave timer pending until the tab click runs the save guard.
    const now = Date.now();
    await page.clock.install({ time: now });
    await page.clock.pauseAt(now + 1000);
    await body.fill("Keep this draft");
    await notesTab.click();
    await page.clock.resume();
    await expect(body).toHaveValue("Keep this draft");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();

    // Continue editing, then start another draft before that edit's debounce fires.
    await body.fill("Keep this draft\nAnd the next edit");
    await page.keyboard.press("Meta+K");
    await page.keyboard.type("new note");
    await page
      .getByRole("dialog", { name: "Command menu" })
      .getByRole("option", { name: "New note", exact: true })
      .click();
    await expect(body).toHaveValue("");
    await body.fill("A separate draft");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    const notes = await page.evaluate(() =>
      (globalThis as AppGlobal).dayboard.ipc.invoke<Note[]>("notes:list"),
    );
    expect(notes).toHaveLength(4);
    expect(notes.find((note) => note.title === "Keep this draft")?.body).toBe(
      "Keep this draft\nAnd the next edit",
    );
    expect(notes.find((note) => note.title === "A separate draft")?.body).toBe("A separate draft");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Command menu starts a fresh note after a new note autosaves", async () => {
  const demo = await launchDemo();
  try {
    const { page } = demo;
    await navigate(page, "Notes");
    await page.getByRole("button", { name: "New note", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Note", exact: true });
    await body.fill("Previously saved note");
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await expect(sidebarItem(page, "Notes").getByRole("img", { name: "3 notes" })).toBeVisible();
    const noteInTab = () =>
      page.evaluate(() => {
        const key = Object.keys(localStorage).find((key) => key.endsWith("tabs"));
        const tabs = JSON.parse(key ? localStorage.getItem(key)! : "{}").tabs;
        return tabs?.[0]?.search?.note;
      });
    await expect.poll(noteInTab).toMatch(/^[0-9a-f-]{36}$/);

    await page.keyboard.press("Meta+K");
    await page.keyboard.type("new note");
    await page
      .getByRole("dialog", { name: "Command menu" })
      .getByRole("option", { name: "New note", exact: true })
      .click();
    await expect(body).toHaveValue("");
    await expect.poll(noteInTab).toBe("new");
    await body.fill("A different note");
    await expect(sidebarItem(page, "Notes").getByRole("img", { name: "4 notes" })).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Notes saves the last edit when quitting before autosave", async ({
  playwright: _playwright,
}, testInfo) => {
  const initial = await launchEmptyProfile();
  const original = "Original note";
  const edited = "Original note\nThis edit was made immediately before quitting.";
  try {
    const { app, page } = initial;
    await navigate(page, "Notes");
    await page.getByText("New note", { exact: true }).click();
    const body = page.getByRole("textbox", { name: "Note", exact: true });
    await body.fill(original);
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();

    const editStartedAt = Date.now();
    await body.fill(edited);
    const closed = app.waitForEvent("close");
    const quitStartedAt = await app.evaluate(({ app }) => {
      const time = Date.now();
      // Let the evaluator return before the quit destroys its connection.
      setImmediate(() => app.quit());
      return time;
    });
    expect(quitStartedAt - editStartedAt).toBeLessThan(600);
    await closed;

    const reopened = await launchEmptyProfile(initial.profile);
    try {
      await navigate(reopened.page, "Notes");
      await reopened.page.getByRole("button", { name: /^Original note/ }).click();
      const reopenedBody = reopened.page.getByRole("textbox", { name: "Note", exact: true });
      await expect(reopenedBody).toBeVisible();
      await reopened.page.screenshot({ path: testInfo.outputPath("note-after-relaunch.png") });
      await expect(reopenedBody).toHaveValue(edited, { timeout: 1_000 });
      expect([...initial.errors, ...reopened.errors]).toEqual([]);
    } finally {
      await reopened.close();
    }
  } finally {
    await initial.close();
  }
});

// The second note is from a chat without Google data, whose header alone would count as having some.
for (const { name, googleData, edit } of [
  { name: "", googleData: true, edit: "My unsaved text" },
  {
    name: " (chat without Google data)",
    googleData: false,
    edit: "My unsaved text\n\n_Saved from the Assistant on January 1, 2027._",
  },
])
  test(`Notes keeps an unsaved draft available when a quit save fails${name}`, async () => {
    const initial = await launchEmptyProfile();
    try {
      const { app, page } = initial;
      const note = await page.evaluate(
        (googleData) =>
          (globalThis as AppGlobal).dayboard.ipc.invoke<Note>("notes:save", {
            title: "Original note",
            body: "Original text",
            // As a note saved from a chat is.
            googleData,
          }),
        googleData,
      );
      await navigate(page, "Notes");
      await page.getByRole("button", { name: /^Original note/ }).click();
      const body = page.getByRole("textbox", { name: "Note", exact: true });
      await expect(body).toHaveValue(note.body);

      await page.evaluate(
        ({ id, title }) =>
          (globalThis as AppGlobal).dayboard.ipc.invoke("notes:save", {
            id,
            title,
            body: "An edit from another client",
          }),
        note,
      );
      await body.fill(edit);
      const warning = await app.evaluate(
        ({ app, dialog }) =>
          new Promise<{ title?: string; buttons?: string[] }>((resolve) => {
            const showMessageBox = dialog.showMessageBox;
            dialog.showMessageBox = async (
              windowOrOptions: BaseWindow | MessageBoxOptions,
              options?: MessageBoxOptions,
            ) => {
              dialog.showMessageBox = showMessageBox;
              const message =
                options ?? ("isDestroyed" in windowOrOptions ? undefined : windowOrOptions);
              resolve({ title: message?.title, buttons: message?.buttons });
              return { response: 0, checkboxChecked: false };
            };
            app.quit();
          }),
      );
      expect(warning).toEqual({
        title: "Changes are still saving",
        buttons: ["Keep Open", "Quit Without Waiting"],
      });
      await expect(body).toHaveValue(edit);
      await expect(
        page.getByRole("alert").filter({ hasText: "This note changed elsewhere" }),
      ).toBeVisible();
      await page.getByRole("button", { name: "Save my edits as a new note" }).click();
      await expect(
        page.getByRole("list", { name: "Notes" }).getByText("My unsaved text"),
      ).toBeVisible();
      // The copy may repeat what the original held, so it keeps the mark.
      const saved = await page.evaluate(() =>
        (globalThis as AppGlobal).dayboard.ipc.invoke<Note[]>("notes:list"),
      );
      expect(saved.find((item) => item.body === edit)?.googleData).toBe(googleData);
      expect(initial.errors).toEqual([]);
    } finally {
      await initial.close();
    }
  });

test("⌘K finds a note by title and starts a new one", async () => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    const menu = page.getByRole("dialog", { name: "Command menu" });
    await expect(sidebarItem(page, "Home")).toBeVisible();
    await page.keyboard.press("Meta+K");
    await page.keyboard.type("launch check");
    await menu.getByRole("option", { name: "Launch checklist" }).click();
    await expect(page.getByRole("textbox", { name: "Note title" })).toHaveValue("Launch checklist");

    await page.keyboard.press("Meta+K");
    await page.keyboard.type("new note");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Note title" })).toHaveValue("");
    await expect(page.getByText("New note", { exact: true })).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("an Assistant chat saves as a note", async () => {
  const demo = await launchDemo();
  try {
    const page = demo.page;
    await navigate(page, "Assistant");
    const input = page.getByRole("textbox", { name: /^Message / });
    await input.fill("What's on my plate today?");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("button", { name: "Save chat as note" })).toBeEnabled();
    await page.getByRole("button", { name: "Save chat as note" }).click();
    await page.getByRole("button", { name: "Open", exact: true }).click();
    const body = page.getByRole("textbox", { name: "Note", exact: true });
    await expect(body).toHaveValue(/Saved from the Assistant/);
    await expect(body).toHaveValue(/\*\*You:\*\* What's on my plate today\?/);
    await expect(body).toHaveValue(/\*\*Assistant:\*\* /);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Settings shows memory, usage and agent activity, and memory can be added, learned and forgotten", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    const ai = await openSettings(demo.app, demo.page, "AI");
    const memories = ai.getByRole("list", { name: "Memories" });
    await expect(memories).toContainText("I prefer short replies, three sentences at most.");
    await expect(memories).toContainText("Learned from your edits");
    await expect(ai.getByRole("switch", { name: "Use memory" })).toBeChecked();

    await ai.getByRole("textbox", { name: "New memory" }).fill("Call me Alex, not Alexander");
    await ai.getByRole("button", { name: "Remember", exact: true }).click();
    await expect(memories.getByText("Call me Alex, not Alexander")).toBeVisible();
    await expect(ai.getByRole("textbox", { name: "New memory" })).toHaveValue("");

    // Edits to a reply draft teach a preference (the demo answers with a fixed one).
    const learned = await demo.page.evaluate(() =>
      (globalThis as AppGlobal).dayboard.ipc.invoke<{ learned: string | null }>("memory:learn", {
        draft: "Hi Sam, thanks so much for reaching out about lunch! Today works great.",
        sent: "Today works.",
      }),
    );
    expect(learned.learned).toBe("Skip the greeting and get straight to the point.");
    // A learned preference is only a suggestion until the user confirms it.
    await expect(
      memories.getByText("Skip the greeting and get straight to the point."),
    ).toHaveCount(0);
    await demo.page.evaluate(
      (text) =>
        (globalThis as AppGlobal).dayboard.ipc.invoke("memory:add", { text, source: "learned" }),
      learned.learned,
    );
    await expect(
      memories.getByText("Skip the greeting and get straight to the point."),
    ).toBeVisible();

    await ai.getByRole("button", { name: "Forget: Call me Alex, not Alexander" }).click();
    await expect(memories.getByText("Call me Alex, not Alexander")).toHaveCount(0);

    await expect(ai.getByRole("img", { name: /Requests per day/ })).toBeVisible();
    const byModel = ai.getByRole("table", { name: "Usage by model" });
    await expect(byModel).toContainText("claude-sonnet-5-5");
    await expect(byModel).toContainText("gpt-5.6-sol");
    await byModel.scrollIntoViewIfNeeded();
    await ai.screenshot({
      path: testInfo.outputPath("settings-memory-usage.png"),
    });

    await ai.getByRole("tab", { name: "MCP Servers", exact: true }).click();
    const activity = ai.getByRole("list", { name: "Agent activity" });
    await expect(activity).toContainText("create_task");
    await expect(activity).toContainText("Reminder not found");
    await expect(activity.getByText("Failed", { exact: true })).toBeVisible();
    await expect(activity.getByRole("listitem")).toHaveCount(5);
    await ai.getByRole("switch", { name: "Show changes only" }).click();
    await expect(activity.getByRole("listitem")).toHaveCount(2);
    await expect(activity).not.toContainText("list_inbox");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
