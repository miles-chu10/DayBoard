// Runs the real main/index.ts, quit guard, update handlers and outbox over a stand-in Electron, to
// check that quitting and installing an update never drop a failed email without asking.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { setImmediate as settle, setTimeout as nextTimer } from "node:timers/promises";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

process.env.DAYBOARD_RELEASE = "1";

// The updater's background check, 30 seconds after launch, would keep this process running.
const { setTimeout: startTimer } = globalThis;
globalThis.setTimeout = (callback, ms, ...args) => {
  const timer = startTimer(callback, ms, ...args);
  return ms >= 30_000 ? timer.unref() : timer;
};

// Everything main/index.ts and the update handlers import, apart from the modules under test.
const standIns = {
  electron: `export const { powerMonitor, autoUpdater } = globalThis.quitTest;`,
  "electron-updater": `export const { autoUpdater } = globalThis.quitTest.updater;`,
  "platform/index": `export const { app, dialog, ipcMain, logger, reminders } = globalThis.quitTest;`,
  "platform/native-theme": `
    export const loadNativeTheme = async () => {};
    export const drainNativeThemeWrites = async () => {};`,
  "handlers/index": `
    import { runAppOperation } from "./services/runtime-activity.js";
    globalThis.quitTest.runAppOperation = runAppOperation;
    export const registerHandlers = () => {};`,
  "handlers/list-sync": `export const startListSync = () => {};`,
  "handlers/productivity": `export const drainProductivityWrites = async () => {};`,
  "handlers/note-drafts": `
    export const flushRendererNoteDrafts = () => globalThis.quitTest.flushNotes();`,
  "handlers/usage": `
    export const registerUsageCheckIn = () => ({ start() {} });
    export const registerFoundVia = () => {};`,
  "handlers/mail": `
    import { createOutbox } from "./services/mail-outbox.js";
    const outbox = createOutbox({ send: globalThis.quitTest.send, onResult() {} });
    globalThis.quitTest.outbox = outbox;
    export const drainMailOutbox = outbox.drain;
    export const hasUnsentMail = () => outbox.unsent() > 0;
    export const heldMailCount = outbox.held;
    export const mailFailureCount = outbox.failureCount;
    export const mailFailureSince = outbox.failureSince;`,
  window: `
    export const acquireSingleInstanceLock = () => true;
    export const createMainWindow = async () => {};
    export const focusMainWindow = async () => globalThis.quitTest.focus("main");
    export const getMainWindow = () => globalThis.quitTest.mainWindow;
    export const isMainRoute = () => false;
    export const keepMainWindowLoadedWhile = () => {};
    export const setupApplicationMenu = () => {};`,
  "update-window": `
    export const createUpdateWindowHost = () => ({
      show() {}, close() {}, isOpen: () => true, owns: (window) => window === "update",
    });`,
  "system-panels/index": `
    export const startSystemPanels = () => {};
    export const stopSystemPanels = () => {};`,
  "system-panels/panel-window": `export const showPanel = async () => {};`,
  "services/mcp-http-server": `export const startMcpHttpServer = () => {};`,
  "services/mcp-port": `export const mcpProjectIdForProfile = () => {};`,
  "services/agenda-store": `
    export const drainAgendaStore = async () => void globalThis.quitTest.saved.push("agenda");`,
  "services/list-sync-store": `
    export const drainListSyncStore = async () => void globalThis.quitTest.saved.push("reminders");`,
  "services/apple-reminders": `export const clearReminderIdentities = () => {};`,
  "services/demo-data": `export const isDemoMode = () => false;`,
  "services/release-notes": `export const createReleaseNotesReader = () => async () => null;`,
  "services/json-store": `export const createJsonStore = () => ({});`,
  "services/settings-store": `
    export const getSettings = async () => ({ general: {} });
    export const drainSettingsStores = async () => {};`,
  "services/update-preferences": `
    const value = { automaticDownload: false, skippedVersion: null };
    export const updatePreferences = { read: async () => value, update: async () => value };`,
  "services/ai/attachments": `export const clearAttachmentPicks = () => {};`,
};

const standInPlugin = {
  name: "stand-ins",
  setup(build) {
    const main = new URL("../main", import.meta.url).pathname;
    build.onResolve({ filter: /.*/ }, ({ path, resolveDir, kind }) => {
      if (kind === "entry-point") return undefined;
      const absolute = path.startsWith(".")
        ? new URL(path, `file://${resolveDir}/`).pathname
        : path;
      const name = absolute.replace(`${main}/`, "").replace(/\.js$/, "");
      return name in standIns ? { path: name, namespace: "stand-in" } : undefined;
    });
    build.onLoad({ filter: /.*/, namespace: "stand-in" }, ({ path }) => ({
      contents: standIns[path],
      resolveDir: main,
    }));
  },
};

/** Starts the app's main process with an update on offer. Every question gets `answer`. */
async function launch(t, { answer = "Keep Open", flushNotes = async () => {} } = {}) {
  const sending = new Map();
  const handlers = new Map();
  const asked = [];
  let focused = "update";
  let quits = 0;
  let installs = 0;
  let finishDownload;
  let failDownload;

  const updater = Object.assign(new EventEmitter(), {
    setFeedURL() {},
    checkForUpdates: async () => ({ isUpdateAvailable: true, updateInfo: { version: "9.9.9" } }),
    downloadUpdate: () =>
      new Promise((resolve, reject) => {
        failDownload = () => reject(new Error("offline"));
        finishDownload = async () => {
          updater.emit("update-downloaded", { version: "9.9.9" });
          resolve([]);
          await settle();
        };
      }),
    quitAndInstall: () => {
      installs += 1;
    },
  });
  const app = Object.assign(new EventEmitter(), {
    isPackaged: true,
    whenReady: async () => {},
    getVersion: () => "1.0.0",
    getPath: () => "/nonexistent",
    /** Command-Q, the Dock's Quit and app.quit() all arrive as before-quit. */
    quit: () => {
      const event = {
        defaultPrevented: false,
        preventDefault() {
          this.defaultPrevented = true;
        },
      };
      app.emit("before-quit", event);
      if (!event.defaultPrevented) quits += 1;
    },
  });
  const quitTest = {
    app,
    saved: [],
    updater: { autoUpdater: updater },
    powerMonitor: new EventEmitter(),
    autoUpdater: {
      once: (event, listener) => event === "update-downloaded" && listener(),
      removeListener() {},
    },
    focus: (name) => {
      focused = name;
      app.emit("browser-window-focus", {}, name);
    },
    mainWindow: {
      isFocused: () => focused === "main",
      isDestroyed: () => false,
      isEnabled: () => true,
      setEnabled() {},
    },
    dialog: {
      showMessageBox: async ({ title, buttons }) => {
        asked.push(title);
        return { response: Math.max(0, buttons.indexOf(answer)) };
      },
    },
    ipcMain: {
      handle: (channel, handler) => handlers.set(channel, handler),
      broadcast() {},
      abortStreams() {},
    },
    logger: { warn() {}, error: (_scope, _message, error) => assert.fail(error) },
    reminders: { abandonAccessRequests() {} },
    flushNotes,
    send: (name) =>
      new Promise((_resolve, reject) => {
        sending.set(name, () => reject(new Error(`${name} rejected`)));
      }),
  };
  globalThis.quitTest = quitTest;
  t.after(() => delete globalThis.quitTest);
  await loadTs("main/index.ts", [standInPlugin]);
  await settle();
  const call = (channel) => handlers.get(channel)({});
  await call("updates:check");
  assert.equal(call("updates:status").phase, "available");

  return {
    asked,
    saved: quitTest.saved,
    call,
    phase: () => call("updates:status").phase,
    quits: () => quits,
    installs: () => installs,
    queue: (name) => quitTest.outbox.queue(name, 0),
    /** Work the update has to wait for; returns what ends it. */
    startWork: () => {
      let finish;
      void quitTest.runAppOperation(() => new Promise((resolve) => (finish = resolve)));
      return async () => {
        finish();
        await settle();
      };
    },
    /** Focusing any window but the update's calls off a relaunch that is still downloading. */
    focus: quitTest.focus,
    fail: async (name) => {
      sending.get(name)();
      await settle();
    },
    finishDownload: () => finishDownload(),
    failDownload: () => failDownload(),
    /** macOS refuses the update while it prepares. */
    rejectUpdate: async () => {
      updater.emit("error", new Error("bad signature"));
      await settle();
    },
    pressQuit: async () => {
      app.quit();
      // The guard asks, or quits again, a few turns later.
      for (let turn = 0; turn < 20; turn += 1) await nextTimer(1);
    },
  };
}

const NOT_SENT = "An email wasn't sent";

test("quitting with nothing pending asks nothing", async (t) => {
  const item = await launch(t);
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[], 1]);
});

test("quitting and installing an update both save the Google data marks", async (t) => {
  await t.test("quit", async (t) => {
    const item = await launch(t);
    await item.pressQuit();
    assert.deepEqual([item.saved, item.quits()], [["agenda", "reminders"], 1]);
  });
  await t.test("install", async (t) => {
    const item = await launch(t);
    const installed = item.call("updates:installNow");
    await settle();
    await item.finishDownload();
    await installed;
    assert.deepEqual([item.saved, item.installs()], [["agenda", "reminders"], 1]);
  });
});

test("quitting asks about an email that fails while it saves", async (t) => {
  let item;
  const flushNotes = () => item.fail("reply");
  item = await launch(t, { flushNotes });
  item.queue("reply");
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[NOT_SENT], 0]);
  assert.equal(item.installs(), 0);
});

/** Downloads the update, then clicks Install while other work keeps it waiting. */
async function installWhileBusy(item) {
  const downloaded = item.call("updates:download");
  await settle();
  await item.finishDownload();
  await downloaded;
  const finishWork = item.startWork();
  const installed = item.call("updates:installNow");
  await settle();
  assert.equal(item.phase(), "preparing");
  return { finishWork, installed };
}

test("quitting asks once about an email that failed while an update waits to install", async (t) => {
  const item = await launch(t);
  const { finishWork, installed } = await installWhileBusy(item);
  item.queue("reply");
  await item.fail("reply");
  // The draft reopens behind the "Preparing update" message, even with the dashboard in front.
  item.focus("main");
  const pressed = item.pressQuit();
  await finishWork();
  await pressed;
  await installed;
  assert.deepEqual([item.asked, item.quits(), item.installs()], [[NOT_SENT], 0, 0]);
  assert.equal(item.phase(), "downloaded");
  // The question brought the dashboard and the draft to the front.
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[NOT_SENT], 1]);
});

test("after a cancelled quit, the next update asks its own question", async (t) => {
  const item = await launch(t);
  const { finishWork, installed } = await installWhileBusy(item);
  item.queue("reply");
  await item.fail("reply");
  const pressed = item.pressQuit();
  await finishWork();
  await pressed;
  await installed;
  const again = item.call("updates:installNow");
  item.queue("second reply");
  await item.fail("second reply");
  await again;
  assert.deepEqual([item.asked, item.installs()], [[NOT_SENT, NOT_SENT], 0]);
});

test("quitting just before the update starts to prepare asks once", async (t) => {
  // Saving notes keeps the quit busy until after the update has found the failed email.
  let noteSaves = 0;
  const flushNotes = async () => {
    noteSaves += 1;
    if (noteSaves === 1) await nextTimer(10);
  };
  const item = await launch(t, { flushNotes });
  const finishWork = item.startWork();
  const installed = item.call("updates:installNow");
  await settle();
  item.queue("reply");
  await item.fail("reply");
  const pressed = item.pressQuit();
  await item.finishDownload();
  assert.equal(item.phase(), "preparing");
  await finishWork();
  await pressed;
  await installed;
  assert.deepEqual([item.asked, item.quits(), item.installs()], [[NOT_SENT], 0, 0]);
});

test("a quit cancelled during the download leaves the update its own question", async (t) => {
  let notesFail = true;
  const flushNotes = async () => {
    if (notesFail) throw new Error("not saved");
  };
  const item = await launch(t, { flushNotes });
  const installed = item.call("updates:installNow");
  await settle();
  await item.pressQuit();
  notesFail = false;
  item.queue("reply");
  await item.fail("reply");
  await item.finishDownload();
  await installed;
  assert.deepEqual(item.asked, ["Changes are still saving", NOT_SENT]);
  assert.deepEqual([item.quits(), item.installs()], [0, 0]);
});

test("a dashboard in front when the update is called off has shown the draft", async (t) => {
  const item = await launch(t);
  const { finishWork } = await installWhileBusy(item);
  item.focus("main");
  item.queue("reply");
  await item.fail("reply");
  await item.rejectUpdate();
  await finishWork();
  item.focus("settings");
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[], 1]);
});

test("keeping DayBoard open also calls off an update still waiting for work", async (t) => {
  const item = await launch(t);
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const { installed } = await installWhileBusy(item);
  void item.pressQuit();
  await settle();
  // The quit stops waiting before the update does.
  t.mock.timers.tick(3_500);
  await installed;
  assert.deepEqual([item.asked, item.quits()], [["Changes are still saving"], 0]);
  assert.deepEqual([item.installs(), item.phase()], [0, "downloaded"]);
});

test("quitting asks about an email that failed while an update downloads to install", async (t) => {
  const item = await launch(t);
  void item.call("updates:installNow");
  await settle();
  assert.equal(item.phase(), "downloading");
  item.queue("reply");
  await item.fail("reply");
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[NOT_SENT], 0]);
});

test("choosing to discard the email quits", async (t) => {
  const item = await launch(t, { answer: "Quit and Discard" });
  void item.call("updates:installNow");
  await settle();
  item.queue("reply");
  await item.fail("reply");
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[NOT_SENT], 1]);
});

test("quitting asks about an email that failed before the update's download did", async (t) => {
  const item = await launch(t);
  void item.call("updates:installNow");
  await settle();
  item.queue("reply");
  await item.fail("reply");
  item.failDownload();
  await settle();
  // Settings doesn't show the draft either.
  item.focus("settings");
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[NOT_SENT], 0]);
});

test("installing again asks about an email that failed during the first try", async (t) => {
  const item = await launch(t);
  void item.call("updates:installNow");
  await settle();
  item.queue("reply");
  await item.fail("reply");
  item.focus("settings");
  const installed = item.call("updates:installNow");
  await item.finishDownload();
  await installed;
  assert.deepEqual([item.asked, item.installs()], [[NOT_SENT], 0]);
});

test("once the dashboard has been in front, a quit no longer asks about its draft", async (t) => {
  const item = await launch(t);
  void item.call("updates:installNow");
  await settle();
  item.queue("reply");
  await item.fail("reply");
  item.focus("main");
  item.focus("settings");
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[], 1]);
});

test("an update asks about a failed email itself, then installs without a second question", async (t) => {
  const item = await launch(t, { answer: "Install and Discard" });
  const installed = item.call("updates:installNow");
  await settle();
  item.queue("reply");
  await item.fail("reply");
  await item.finishDownload();
  await installed;
  assert.deepEqual([item.asked, item.installs(), item.phase()], [[NOT_SENT], 1, "installing"]);
  // The updater's own quit must go through untouched.
  await item.pressQuit();
  assert.deepEqual([item.asked, item.quits()], [[NOT_SENT], 1]);
});
