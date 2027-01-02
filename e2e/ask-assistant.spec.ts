import { expect, test, type Page } from "@playwright/test";
import type { AIProvider, AppSettings } from "../main/shared-types";
import {
  BridgeChannel,
  type DayboardBridge,
  type StreamStartRequest,
} from "../shared/bridge-protocol";
import { launchDemo, waitForWindowReady, type DemoApp } from "./fixtures";

const taskTitle = "Prep slides for roadmap sync";
const withheld = /Ask Assistant isn't available for Google Tasks and Google Calendar items/;

/** Treats the sample items as real accounts' data, which demo mode never withholds. */
async function useProvider(demo: DemoApp, provider: AIProvider) {
  const settings = await demo.page.evaluate(() =>
    (
      globalThis as typeof globalThis & { dayboard: DayboardBridge }
    ).dayboard.ipc.invoke<AppSettings>("settings:get"),
  );
  // The Assistant's own pick decides, not the default provider.
  settings.ai.provider = provider === "openai" ? "codex" : "openai";
  settings.ai.assistantProvider = provider;
  await demo.app.evaluate(({ ipcMain }, settings) => {
    ipcMain.removeHandler("app:isDemo");
    ipcMain.handle("app:isDemo", () => false);
    ipcMain.removeHandler("settings:get");
    ipcMain.handle("settings:get", () => settings);
  }, settings);
  await demo.page.waitForLoadState("load");
  await demo.page.reload();
  await waitForWindowReady(demo.page);
}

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

test("Ask Assistant won't send a Google task to a provider that can't get Google data", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    await useProvider(demo, "codex");
    const dialog = await openTask(demo.page);
    await expect(dialog.getByRole("button", { name: "Ask Assistant" })).toBeDisabled();
    await expect(dialog.getByText(withheld)).toBeVisible();
    await demo.page.screenshot({
      path: testInfo.outputPath("ask-assistant-withheld.png"),
      animations: "disabled",
    });
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("Ask Assistant sends a Google task to a provider that may get Google data", async () => {
  const demo = await launchDemo();
  try {
    await useProvider(demo, "openai");
    const dialog = await openTask(demo.page);
    await expect(dialog.getByText(withheld)).toHaveCount(0);
    await dialog.getByRole("button", { name: "Ask Assistant" }).click();
    await expect(demo.page.getByText(`Task: ${taskTitle}`).first()).toBeVisible();
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

/** Changes the providers in place, as the model picker and Settings do. */
async function switchProvider(page: Page, provider: AIProvider) {
  await page.evaluate(async (provider) => {
    const { ipc } = (globalThis as AppGlobal).dayboard;
    const settings = await ipc.invoke<AppSettings>("settings:get");
    await ipc.invoke("settings:update", {
      ...settings,
      ai: { ...settings.ai, provider, assistantProvider: provider },
    });
  }, provider);
}

async function openAssistant(page: Page) {
  await page
    .getByRole("button")
    .filter({ has: page.getByText("Assistant", { exact: true }) })
    .first()
    .click();
}

/** Withholds as it would for a real account; demo mode never does. */
async function leaveRendererDemo(demo: DemoApp) {
  await demo.app.evaluate(({ ipcMain }) => {
    ipcMain.removeHandler("app:isDemo");
    ipcMain.handle("app:isDemo", () => false);
  });
}

/** Answers the next AI request of the window at `url` with `reply` and returns what it was sent. */
async function answerNext(demo: DemoApp, url: string, reply: string) {
  await demo.app.evaluate(
    ({ BrowserWindow }, { channels, url, reply }) => {
      const window = BrowserWindow.getAllWindows().find(({ webContents }) =>
        webContents.getURL().includes(url),
      );
      if (!window) throw new Error(`No window at ${url}`);
      window.webContents.ipc.handleOnce(
        channels.streamStart,
        (event, request: StreamStartRequest) => {
          Object.assign(globalThis, { aiRequest: request });
          event.sender.send(channels.streamChunk, {
            id: request.id,
            chunk: { type: "delta", text: reply },
          });
          event.sender.send(channels.streamChunk, { id: request.id, end: true });
          return { text: reply };
        },
      );
    },
    { channels: BridgeChannel, url, reply },
  );
  return () =>
    demo.app.evaluate(
      () => (globalThis as typeof globalThis & { aiRequest: StreamStartRequest }).aiRequest,
    );
}

test("a chat switched to a provider that can't get Google data leaves its earlier messages out", async ({
  playwright: _playwright,
}, testInfo) => {
  const demo = await launchDemo();
  try {
    await leaveRendererDemo(demo);
    await switchProvider(demo.page, "openai");
    await demo.page.reload();
    await waitForWindowReady(demo.page);
    await openAssistant(demo.page);
    const input = demo.page.getByRole("textbox", { name: "Message" });
    const ask = async (question: string, reply: string) => {
      const request = await answerNext(demo, "main-window.html", reply);
      await input.fill(question);
      await demo.page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(demo.page.locator('[data-from="assistant"]').last()).toContainText(reply);
      return JSON.stringify((await request()).args);
    };
    const notice = demo.page.getByText(/^Messages above aren't sent to/);

    await ask("What is my first meeting?", "Falcon board review at 3 PM.");
    const allowed = await ask("Who is coming?", "Five people from Falcon.");
    expect(allowed).toContain("Falcon board review");
    await expect(notice).toHaveCount(0);

    await switchProvider(demo.page, "claude");
    await expect(notice).toBeVisible();
    const switched = await ask("What should I do next?", "Call the bank.");
    expect(switched).toContain('"expectedProvider":"claude"');
    expect(switched).toContain("What should I do next?");
    expect(switched).toContain("Earlier messages in this chat were left out");
    expect(switched).not.toMatch(/Falcon|What is my first meeting|Who is coming/);
    expect(switched).not.toContain(taskTitle);
    await demo.page.screenshot({
      path: testInfo.outputPath("switched-chat.png"),
      animations: "disabled",
    });

    // What was asked since the switch still carries on, also after a restart of the window.
    await demo.page.reload();
    await waitForWindowReady(demo.page);
    await openAssistant(demo.page);
    const followUp = await ask("And after that?", "Water the plants.");
    expect(followUp).toContain("Call the bank.");
    expect(followUp).not.toContain("Falcon");

    // Nothing was lost: a provider that may get Google data is sent the whole chat again.
    await switchProvider(demo.page, "openai");
    await expect(notice).toHaveCount(0);
    expect(await ask("Sum it all up", "Done.")).toContain("Falcon board review");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("reminders and events added from an answer given with Google data are marked with it", async () => {
  const demo = await launchDemo();
  try {
    await leaveRendererDemo(demo);
    await demo.app.evaluate(({ ipcMain }) => {
      const added: unknown[] = [];
      Object.assign(globalThis, { added });
      ipcMain.removeHandler("reminders:create");
      ipcMain.handle("reminders:create", (_event, input) => void added.push(input));
      ipcMain.removeHandler("calendar:create");
      ipcMain.handle("calendar:create", (_event, input) => void added.push(input));
    });
    const addFrom = async (provider: AppSettings["ai"]["provider"], title: string) => {
      await switchProvider(demo.page, provider);
      await demo.page.reload();
      await waitForWindowReady(demo.page);
      await openAssistant(demo.page);
      const actions = JSON.stringify([
        { type: "reminder", title },
        { type: "event", title: `${title} call`, date: "2027-03-14", time: "10:00" },
      ]);
      await answerNext(demo, "main-window.html", `Here it is.<actions>${actions}</actions>`);
      await demo.page.getByRole("textbox", { name: "Message" }).fill("Suggest two items");
      await demo.page.getByRole("button", { name: "Send", exact: true }).click();
      const answer = demo.page.locator('[data-from="assistant"]').last();
      for (const count of [1, 2]) {
        await answer.getByRole("button", { name: "Add", exact: true }).first().click();
        await expect(answer.getByRole("button", { name: "Added", exact: true })).toHaveCount(count);
      }
    };
    await addFrom("openai", "Prepare for the Falcon board review");
    await addFrom("claude", "Water the plants");
    const added = await demo.app.evaluate(
      () => (globalThis as typeof globalThis & { added: object[] }).added,
    );
    expect(added).toEqual([
      expect.objectContaining({ title: "Prepare for the Falcon board review", googleData: true }),
      expect.objectContaining({
        title: "Prepare for the Falcon board review call",
        date: "2027-03-14",
        googleData: true,
      }),
      expect.not.objectContaining({ googleData: expect.anything() }),
      expect.not.objectContaining({ googleData: expect.anything() }),
    ]);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("an iCloud event mentioned earlier still reaches a provider that can't get Google data", async () => {
  const demo = await launchDemo();
  try {
    await leaveRendererDemo(demo);
    // Lunch is on an iCloud calendar here; every other sample event stays on Google Calendar.
    await demo.app.evaluate(({ ipcMain }) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (...args: unknown[]) => Promise<{ items: object[] }>>;
        }
      )._invokeHandlers;
      const list = handlers.get("calendar:listRange");
      if (!list) throw new Error("No calendar:listRange handler");
      ipcMain.removeHandler("calendar:listRange");
      ipcMain.handle("calendar:listRange", async (...args) => {
        const result = await list(...args);
        return {
          ...result,
          items: result.items.map((item) =>
            "title" in item && item.title === "Lunch with Sam"
              ? { ...item, provider: "apple" }
              : item,
          ),
        };
      });
    });
    await switchProvider(demo.page, "claude");
    await demo.page.reload();
    await waitForWindowReady(demo.page);
    await openAssistant(demo.page);
    const input = demo.page.getByRole("textbox", { name: "Message" });
    const send = async (question: string, reply: string) => {
      const request = await answerNext(demo, "main-window.html", reply);
      await input.fill(question);
      await demo.page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(demo.page.locator('[data-from="assistant"]').last()).toContainText(reply);
      return JSON.stringify((await request()).args);
    };
    await input.fill("@lun");
    await demo.page
      .getByRole("listbox", { name: "Mentions" })
      .getByRole("option", { name: /^Lunch with Sam/ })
      .click();
    await send("Where is this?", "It doesn't say.");
    expect(await send("Move it to tomorrow", "Done.")).toMatch(
      /User message 1: [^"]*event \\+"Lunch with Sam/i,
    );
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("a menu-bar follow-up leaves out an answer given with Google data after a switch", async () => {
  const demo = await launchDemo();
  try {
    await leaveRendererDemo(demo);
    await switchProvider(demo.page, "openai");
    const opened = demo.app.waitForEvent("window", (page) => page.url().endsWith("#menubar"));
    await demo.app.evaluate(({ Menu }) =>
      Menu.getApplicationMenu()?.getMenuItemById("menubar-agenda")?.click(),
    );
    const panel = await opened;
    const input = panel.getByRole("textbox", { name: "Add, ask or search" });
    // The window exists before its page has loaded, and `answerNext` finds it by its address.
    await expect(input).toBeVisible();
    const ask = async (question: string, reply: string) => {
      const request = await answerNext(demo, "#menubar", reply);
      await input.fill(question);
      await input.press("Meta+Enter");
      await expect(panel.getByRole("region", { name: "Ask" })).toContainText(reply);
      return JSON.stringify((await request()).args);
    };

    await ask("What is my first meeting?", "Falcon board review at 3 PM.");
    expect(await ask("Who is coming?", "Five people from Falcon.")).toContain("Falcon board");
    await switchProvider(demo.page, "claude");
    const switched = await ask("What should I do next?", "Call the bank.");
    expect(switched).toContain('"expectedProvider":"claude"');
    expect(switched).toContain("Earlier messages in this chat were left out");
    expect(switched).not.toMatch(/Falcon|Who is coming/);
    expect(await ask("And after that?", "Water the plants.")).toContain("Call the bank.");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("an Ask Assistant question stays unsent when its provider changes first", async () => {
  const demo = await launchDemo();
  try {
    await leaveRendererDemo(demo);
    await switchProvider(demo.page, "openai");
    await demo.page.reload();
    await waitForWindowReady(demo.page);
    const dialog = await openTask(demo.page);
    // Hold the chats back so the provider changes after the click and before the question is sent.
    await demo.app.evaluate(({ ipcMain }) => {
      ipcMain.removeHandler("assistant:getHistory");
      ipcMain.handle(
        "assistant:getHistory",
        () => new Promise((resolve) => Object.assign(globalThis, { releaseChats: resolve })),
      );
    });
    await dialog.getByRole("button", { name: "Ask Assistant" }).click();
    await expect(demo.page.getByText("Loading chats…")).toBeVisible();
    await switchProvider(demo.page, "claude");
    await demo.app.evaluate(() =>
      (globalThis as typeof globalThis & { releaseChats: (history: unknown) => void }).releaseChats(
        { scope: "demo", activeChatId: null, chats: [], legacyImported: true },
      ),
    );

    const input = demo.page.getByRole("textbox", { name: "Message" });
    await expect(demo.page.getByText(/^The question wasn't sent\. It quotes Google/)).toBeVisible();
    await expect(input).toHaveValue("");
    await expect(demo.page.locator('[data-from="user"]')).toHaveCount(0);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("a reminder synced from Google Tasks stays away from a provider that can't get Google data", async ({
  playwright: _playwright,
}, testInfo) => {
  const synced = "Roadmap sync agenda";
  const demo = await launchDemo();
  try {
    await leaveRendererDemo(demo);
    await demo.app.evaluate(({ ipcMain }, title) => {
      const handlers = (
        ipcMain as unknown as {
          _invokeHandlers: Map<string, (...args: unknown[]) => Promise<{ items: object[] }>>;
        }
      )._invokeHandlers;
      const list = handlers.get("reminders:list");
      if (!list) throw new Error("No reminders:list handler");
      ipcMain.removeHandler("reminders:list");
      ipcMain.handle("reminders:list", async (...args) => {
        const result = await list(...args);
        return {
          ...result,
          items: result.items.map((item) =>
            "title" in item && item.title === "Pick up dry cleaning"
              ? { ...item, title, googleData: true }
              : item,
          ),
        };
      });
    }, synced);
    await switchProvider(demo.page, "claude");
    await demo.page.reload();
    await waitForWindowReady(demo.page);
    await demo.page
      .getByRole("button")
      .filter({ has: demo.page.getByText("Reminders", { exact: true }) })
      .first()
      .click();
    await demo.page.getByRole("button", { name: `Open ${synced}`, exact: true }).click();
    const dialog = demo.page.getByRole("dialog", { name: synced });
    await expect(dialog.getByRole("button", { name: "Ask Assistant" })).toBeDisabled();
    await expect(
      dialog.getByText(/^Ask Assistant isn't available for reminders that hold Google data/),
    ).toBeVisible();
    await demo.page.screenshot({
      path: testInfo.outputPath("synced-reminder.png"),
      animations: "disabled",
    });
    await demo.page.keyboard.press("Escape");

    await openAssistant(demo.page);
    const ask = async (question: string) => {
      const request = await answerNext(demo, "main-window.html", `Answer to ${question}`);
      await demo.page.getByRole("textbox", { name: "Message" }).fill(question);
      await demo.page.getByRole("button", { name: "Send", exact: true }).click();
      await expect(demo.page.locator('[data-from="assistant"]').last()).toContainText(question);
      return JSON.stringify((await request()).args);
    };
    const withheldRequest = await ask("What is due");
    expect(withheldRequest).toContain("Call Mom");
    expect(withheldRequest).not.toContain(synced);
    await switchProvider(demo.page, "openai");
    await expect(demo.page.getByText(/^Messages above aren't sent to/)).toHaveCount(0);
    expect(await ask("What is due today")).toContain(synced);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
