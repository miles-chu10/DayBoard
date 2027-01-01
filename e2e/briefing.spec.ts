import { expect, test, type ElectronApplication, type Page } from "@playwright/test";
import type { AppSettings } from "../main/shared-types";
import {
  BridgeChannel,
  type DayboardBridge,
  type StreamStartRequest,
} from "../shared/bridge-protocol";
import { launchDemo } from "./fixtures";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };
type Captured = typeof globalThis & { aiRequests: StreamStartRequest[]; releaseMail?: () => void };

interface RunArgs {
  system: string;
  prompt: string;
  memory?: boolean;
}

async function openAgenda(page: Page) {
  const button = page
    .getByRole("button")
    .filter({ has: page.getByText("Agenda", { exact: true }) })
    .first();
  await button.click();
  await expect(button).toHaveAttribute("aria-current", "page");
}

/** Records what AI runs send at the renderer-to-main boundary, and answers them. */
async function captureRuns(app: ElectronApplication) {
  await app.evaluate(({ BrowserWindow }, channels) => {
    const main = BrowserWindow.getAllWindows().find(({ webContents }) =>
      webContents.getURL().includes("main-window.html"),
    );
    if (!main) throw new Error("The main window is missing");
    const captured = globalThis as Captured;
    captured.aiRequests = [];
    main.webContents.ipc.handle(channels.streamStart, (event, request: StreamStartRequest) => {
      captured.aiRequests.push(request);
      const reply = { type: "delta", text: "Your day is clear." };
      event.sender.send(channels.streamChunk, { id: request.id, chunk: reply });
      event.sender.send(channels.streamChunk, { id: request.id, end: true });
      return { text: reply.text };
    });
  }, BridgeChannel);
}

const requests = (app: ElectronApplication) =>
  app.evaluate(() => (globalThis as Captured).aiRequests);

test("the briefing sends saved preferences and the text of emails that matter", async () => {
  const demo = await launchDemo();
  try {
    await openAgenda(demo.page);
    await captureRuns(demo.app);
    await demo.page.getByRole("button", { name: /^(Brief me|Update brief)$/ }).click();
    await expect(demo.page.getByText("Your day is clear.")).toBeVisible();

    const sent = await requests(demo.app);
    expect(sent).toHaveLength(1);
    expect(sent[0].channel).toBe("ai:run");
    const args = sent[0].args as RunArgs;
    expect(args.memory).toBe(true);
    const inbox = args.prompt.split("## Inbox (latest)")[1];
    // The demo body wraps the preview in a greeting, which only the full text has.
    expect(inbox).toMatch(/Launch announcement — final copy\? \| text: Hi Alex, /);
    expect(inbox.match(/\| text: /g)?.length).toBeLessThanOrEqual(5);
    // An email already read keeps its short preview.
    expect(inbox).toMatch(/\| read \|[^\n]*\| preview: /);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("stopping the briefing while it reads email sends nothing to the provider", async () => {
  const demo = await launchDemo();
  try {
    await openAgenda(demo.page);
    await captureRuns(demo.app);
    await demo.app.evaluate(({ BrowserWindow }) => {
      const main = BrowserWindow.getAllWindows().find(({ webContents }) =>
        webContents.getURL().includes("main-window.html"),
      )!;
      const captured = globalThis as Captured;
      const released = new Promise<void>((resolve) => {
        captured.releaseMail = resolve;
      });
      main.webContents.ipc.handle("mail:getBody", async () => {
        await released;
        return { text: "Held back" };
      });
    });
    const start = demo.page.getByRole("button", { name: /^(Brief me|Update brief)$/ });
    await start.click();
    await demo.page.getByRole("button", { name: "Stop", exact: true }).click();
    await expect(start).toBeVisible();
    await demo.app.evaluate(() => (globalThis as Captured).releaseMail?.());

    // The next briefing is the only one that reaches the provider.
    await start.click();
    await expect(demo.page.getByText("Your day is clear.")).toBeVisible();
    expect(await requests(demo.app)).toHaveLength(1);
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});

test("meeting prep sends saved preferences", async () => {
  const demo = await launchDemo();
  try {
    // Prep for a Google event needs a provider that may receive Google Calendar data.
    await demo.page.evaluate(async () => {
      const ipc = (globalThis as AppGlobal).dayboard.ipc;
      const settings = await ipc.invoke<AppSettings>("settings:get");
      await ipc.invoke("settings:update", {
        ...settings,
        ai: { ...settings.ai, provider: "openai" },
      });
    });
    // From 4 PM to 9:30 PM no demo meeting is within 12 hours, so the card would be hidden.
    const morning = new Date();
    morning.setHours(8, 0, 0, 0);
    await demo.page.clock.setFixedTime(morning);
    await openAgenda(demo.page);
    await captureRuns(demo.app);
    const meeting = demo.page.getByRole("region", { name: "Up next meeting" });
    await meeting.getByRole("button", { name: "Prepare", exact: true }).click();
    await expect(meeting.getByText("Your day is clear.")).toBeVisible();
    const sent = await requests(demo.app);
    expect(sent).toHaveLength(1);
    expect((sent[0].args as RunArgs).memory).toBe(true);
    expect((sent[0].args as RunArgs).prompt).toContain("## Meeting");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
  }
});
