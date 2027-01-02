import { app, dialog, ipcMain, logger, reminders } from "./platform/index.js";
import { registerHandlers } from "./handlers/index.js";
import { startListSync } from "./handlers/list-sync.js";
import { powerMonitor } from "electron";
import {
  acquireSingleInstanceLock,
  createMainWindow,
  focusMainWindow,
  getMainWindow,
  keepMainWindowLoadedWhile,
  setupApplicationMenu,
} from "./window.js";
import { startSystemPanels, stopSystemPanels } from "./system-panels/index.js";
import { showPanel } from "./system-panels/panel-window.js";
import { startMcpHttpServer } from "./services/mcp-http-server.js";
import { mcpProjectIdForProfile } from "./services/mcp-port.js";
import { drainAgendaStore } from "./services/agenda-store.js";
import { drainProductivityWrites } from "./handlers/productivity.js";
import {
  drainMailOutbox,
  hasUnsentMail,
  heldMailCount,
  mailFailureCount,
  mailFailureSince,
} from "./handlers/mail.js";
import { flushRendererNoteDrafts } from "./handlers/note-drafts.js";
import { MailNotSentError } from "./services/mail-outbox.js";
import { createWriteDrain } from "./services/write-drain.js";
import { createSaveQuitGuard } from "./services/quit-guard.js";
import {
  createInstallPreparation,
  MailStillSendingError,
  NotesNotSavedError,
} from "./services/install-preparation.js";
import { drainPendingWrites } from "./services/pending-writes.js";
import { drainListSyncStore } from "./services/list-sync-store.js";
import { drainSettingsStores } from "./services/settings-store.js";
import { clearAttachmentPicks } from "./services/ai/attachments.js";
import { clearReminderIdentities } from "./services/apple-reminders.js";
import { drainNativeThemeWrites, loadNativeTheme } from "./platform/native-theme.js";
import { registerUpdateHandlers } from "./handlers/updates.js";
import { registerFoundVia, registerUsageCheckIn } from "./handlers/usage.js";
import {
  pauseAndDrainAppOperations,
  pauseAppOperations,
  resumeAppOperations,
} from "./services/runtime-activity.js";

let updates: ReturnType<typeof registerUpdateHandlers> | undefined;
// Quitting and installing an update each remember which emails had already failed when they began.
const writes = {
  drainMail: drainMailOutbox,
  mailFailureCount,
  mailFailureSince,
  hasUnsentMail,
  saves: [
    drainProductivityWrites,
    drainPendingWrites,
    drainSettingsStores,
    drainAgendaStore,
    drainListSyncStore,
    drainNativeThemeWrites,
  ],
};
const quitWrites = createWriteDrain(writes);
const installWrites = createWriteDrain(writes);

// The failed emails counted at the Install click. A later one reopens its draft behind the update,
// so quitting and installing both report it until the dashboard has been in front.
let unseenFrom: number | undefined;
// A quit asks about unfinished work itself, so an update that is also closing DayBoard doesn't.
let quitAsks = false;

const preparingUpdate = () => updates?.status().phase === "preparing";

/** While an update prepares, its message covers the dashboard. */
function noteDashboardSeen(): void {
  if (!preparingUpdate() && getMainWindow()?.isFocused()) unseenFrom = undefined;
}

function beginInstall(): void {
  noteDashboardSeen();
  unseenFrom ??= mailFailureCount();
  installWrites.begin(unseenFrom);
  if (!preparingUpdate()) quitAsks = false;
}

// macOS is shutting down, restarting or logging out. A question here would hold that up, so
// held emails are sent without asking, as they were before the confirmation existed.
let systemShuttingDown = false;
let restoreDashboardInput: (() => void) | undefined;

/** Asks about work that didn't finish; true goes ahead with the quit or the update's relaunch. */
async function confirmUnfinished(error: unknown, action: "quit" | "install"): Promise<boolean> {
  const quitting = action === "quit";
  if (error instanceof MailNotSentError) {
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "An email wasn't sent",
      message: error.message,
      detail: `Keep DayBoard open to edit it and send it again. ${quitting ? "Quitting" : "Installing"} now discards what you wrote.`,
      buttons: ["Keep Open", quitting ? "Quit and Discard" : "Install and Discard"],
      defaultId: 0,
      cancelId: 0,
    });
    if (result.response === 1) return true;
    // The draft reopened in the main window, which may be closed.
    void focusMainWindow().catch(() => undefined);
    return false;
  }
  if (error instanceof NotesNotSavedError) {
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "A note isn't saved",
      message: "Your latest changes to a note haven't been saved. Install the update anyway?",
      detail: "Keep DayBoard open to save the note. Installing now may lose those changes.",
      buttons: ["Keep Open", "Install Anyway"],
      defaultId: 0,
      cancelId: 0,
    });
    return result.response === 1;
  }
  if (error instanceof MailStillSendingError) {
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "An email is still sending",
      message: `An email hasn't finished sending. ${quitting ? "Quit" : "Install the update"} anyway?`,
      detail: `Keep DayBoard open to let it finish. ${quitting ? "Quitting" : "Installing"} now may stop it and lose its text.`,
      buttons: ["Keep Open", quitting ? "Quit Anyway" : "Install Anyway"],
      defaultId: 0,
      cancelId: 0,
    });
    return result.response === 1;
  }
  const result = await dialog.showMessageBox({
    type: "warning",
    ...(quitting
      ? {
          title: "Changes are still saving",
          message: "Some changes have not finished saving.",
          detail:
            "Keep DayBoard open to let them finish. Quitting now may leave those changes unfinished.",
        }
      : {
          title: "DayBoard is still working",
          message: "DayBoard is still finishing some work. Install the update anyway?",
          detail:
            "An assistant reply, a sign-in or a change may still be in progress. Installing now may leave it unfinished.",
        }),
    buttons: ["Keep Open", quitting ? "Quit Without Waiting" : "Install Anyway"],
    defaultId: 0,
    cancelId: 0,
  });
  return result.response === 1;
}

const saveBeforeQuit = createSaveQuitGuard({
  confirmBeforeDrain: async () => {
    noteDashboardSeen();
    quitWrites.begin(unseenFrom);
    quitAsks = true;
    if (systemShuttingDown || !heldMailCount()) return true;
    const result = await dialog.showMessageBox({
      type: "warning",
      title: "Emails are waiting to send",
      message: "Send pending emails now and quit?",
      detail: "Keeping DayBoard open preserves the remaining Undo send time.",
      buttons: ["Keep Open", "Send and Quit"],
      defaultId: 0,
      cancelId: 0,
    });
    return result.response === 1;
  },
  flushBeforeDrain: async () => {
    const window = getMainWindow();
    if (window && !window.isDestroyed() && window.isEnabled()) {
      // Don't admit more edits between the renderer's acknowledgement and native quit.
      window.setEnabled(false);
      restoreDashboardInput = () => {
        if (!window.isDestroyed()) window.setEnabled(true);
      };
    }
    await flushRendererNoteDrafts();
  },
  drain: async () => {
    // An unanswered macOS permission prompt is not a change to save.
    reminders.abandonAccessRequests();
    await pauseAndDrainAppOperations();
    await quitWrites.drain();
  },
  onCancelled: () => {
    // Keeping DayBoard open answers for an update still preparing, which is then called off.
    quitAsks = preparingUpdate();
    resumeAppOperations();
    restoreDashboardInput?.();
    restoreDashboardInput = undefined;
  },
  isUpdateInstallReady: () => updates?.status().phase === "installing",
  confirmUnfinished: (error) => confirmUnfinished(quitWrites.mailProblem() ?? error, "quit"),
  resumeQuit: () => {
    clearAttachmentPicks();
    clearReminderIdentities();
    app.quit();
  },
});

if (acquireSingleInstanceLock()) {
  let quitting = false;
  app.on("before-quit", (event) => {
    void saveBeforeQuit(event).catch((error) => {
      logger.warn("main", "Quit cancelled because pending changes could not be checked", error);
    });
    // The guard cancels synchronously while saves drain; only a quit that goes ahead closes windows.
    quitting = !event.defaultPrevented;
  });
  // Squirrel closes every window before it quits, so an installing update must not be held open.
  keepMainWindowLoadedWhile(() => !quitting && updates?.status().phase !== "installing");

  app.on("window-all-closed", () => {
    if (process.platform !== "darwin") app.quit();
  });

  app.on("will-quit", stopSystemPanels);
  app.on("browser-window-focus", noteDashboardSeen);

  app.on("activate", () => {
    // Only the dashboard counts: a Dock click while Settings, the update window or a panel is
    // open still brings the dashboard back.
    const window = getMainWindow();
    if (window && !window.isDestroyed()) {
      if (window.isVisible() && !window.isMinimized()) return;
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    } else {
      void createMainWindow().catch((error) =>
        logger.error("main", "Failed to reopen main window", error),
      );
    }
  });

  void app
    .whenReady()
    .then(async () => {
      powerMonitor.on("shutdown", () => {
        systemShuttingDown = true;
      });
      await loadNativeTheme();
      registerHandlers();
      updates = registerUpdateHandlers({
        onInstallRequested: beginInstall,
        prepareForInstall: createInstallPreparation({
          flushNotes: flushRendererNoteDrafts,
          drainOperations: async () => {
            // An unanswered macOS permission prompt is not a change to save.
            reminders.abandonAccessRequests();
            const drained = pauseAndDrainAppOperations();
            // Generated text, such as the daily briefing, can run for minutes and saves nothing.
            ipcMain.abortStreams("ai:run");
            await drained;
          },
          closeGate: pauseAppOperations,
          drainWrites: installWrites.drain,
          mailProblem: installWrites.mailProblem,
          confirmUnfinished: async (error) => !quitAsks && confirmUnfinished(error, "install"),
          resume: resumeAppOperations,
        }),
        resumeAfterInstallFailure: () => {
          resumeAppOperations();
          // Once the update's message is gone, a dashboard already in front shows the draft.
          queueMicrotask(noteDashboardSeen);
        },
      });
      const usageCheckIn = registerUsageCheckIn();
      registerFoundVia();
      setupApplicationMenu({
        checkForUpdates: () => updates!.checkNow(),
        openQuickCapture: () => void showPanel("capture"),
        openMenuBarAgenda: () => void showPanel("menubar"),
      });
      startMcpHttpServer(
        mcpProjectIdForProfile(
          process.env.DAYBOARD_USER_DATA === undefined ? undefined : app.getPath("userData"),
        ),
      );
      startSystemPanels();
      await createMainWindow();
      startListSync();
      updates.startAutomatic();
      usageCheckIn.start();
    })
    .catch((error) => {
      logger.error("main", "Failed to start DayBoard", error);
      app.quit();
    });
}
