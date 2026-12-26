// Window management for the standalone Electron app: single-instance lock, the main and settings
// windows, and the standard macOS app menu. Loads electron-vite's `out/` layout: dev uses
// `ELECTRON_RENDERER_URL` (electron-vite dev server), packaged/built runs load `out/renderer/*`.

import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  dialog,
  Menu,
  nativeTheme,
  shell,
} from "electron";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { ipcMain, logger } from "./platform/index.js";
import type { SettingsTab } from "../shared/settings-navigation.js";
import { registerTrustedWindow } from "./platform/ipc.js";
import { copyFeedbackAddress, openFeedbackEmail } from "./services/feedback.js";
import { FEEDBACK_EMAIL } from "../shared/feedback.js";
import {
  isAllowedWindowNavigation,
  isExternalWebUrl,
  mainWindowCloseAction,
  windowEntryUrl,
} from "./platform/window-policy.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// Built output is out/main/window.js; renderer HTML lives at out/renderer/*.
const RENDERER_ROOT = path.join(__dirname, "..", "renderer");
const PRELOAD_PATH = path.join(__dirname, "..", "preload", "index.cjs");

let mainWindow: BrowserWindow | null = null;
let settingsWindow: BrowserWindow | null = null;
/** Tabs open in the main window, reported by its renderer; ⌘W closes a tab while there are two. */
let mainTabCount = 1;

export function setMainTabCount(count: number): void {
  mainTabCount = count;
}

let keepMainWindowLoaded: () => boolean = () => false;

/** While `when` holds, closing the dashboard hides it and reopening shows it as it was. */
export function keepMainWindowLoadedWhile(when: () => boolean): void {
  keepMainWindowLoaded = when;
}

function closeFocusedWindow(): void {
  const focused = BrowserWindow.getFocusedWindow() ?? mainWindow;
  // A closed dashboard stays loaded but hidden; ⌘W must not close its tabs out of sight.
  if (!focused || focused.isDestroyed() || !focused.isVisible()) return;
  if (focused === mainWindow && mainTabCount > 1)
    ipcMain.broadcast("tabs:command", { action: "close" });
  else focused.close();
}

export function secureWebPreferences(): BrowserWindowConstructorOptions["webPreferences"] {
  return {
    preload: PRELOAD_PATH,
    contextIsolation: true,
    sandbox: true,
    nodeIntegration: false,
  };
}

export function hardenWindow(
  window: BrowserWindow,
  entryUrl: string,
  options: { channels?: ReadonlySet<string> } = {},
): void {
  registerTrustedWindow(window.webContents, entryUrl, options);
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternalWebUrl(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  window.webContents.on("will-navigate", (event, url) => {
    if (isAllowedWindowNavigation(url, entryUrl)) return;
    event.preventDefault();
    if (isExternalWebUrl(url)) void shell.openExternal(url);
  });
}

export function entryUrl(htmlFileName: string): string {
  const devServer = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL;
  return windowEntryUrl(htmlFileName, RENDERER_ROOT, devServer);
}

export async function createMainWindow(): Promise<BrowserWindow> {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    return mainWindow;
  }

  const window = new BrowserWindow({
    width: 1100,
    height: 800,
    minWidth: 800,
    minHeight: 600,
    title: "DayBoard",
    show: false,
    titleBarStyle: "hiddenInset",
    trafficLightPosition: { x: 16, y: 19 },
    vibrancy:
      process.platform === "darwin" &&
      !nativeTheme.prefersReducedTransparency &&
      !nativeTheme.shouldUseHighContrastColors
        ? "sidebar"
        : undefined,
    visualEffectState: "followWindow",
    webPreferences: secureWebPreferences(),
  });
  mainWindow = window;
  const updateMaterial = () => {
    if (process.platform !== "darwin" || window.isDestroyed()) return;
    window.setVibrancy(
      nativeTheme.prefersReducedTransparency || nativeTheme.shouldUseHighContrastColors
        ? null
        : "sidebar",
    );
  };
  nativeTheme.on("updated", updateMaterial);
  window.on("focus", updateMaterial);
  window.once("closed", () => nativeTheme.removeListener("updated", updateMaterial));
  const url = entryUrl("main-window.html");
  hardenWindow(window, url);

  window.once("ready-to-show", () => window.show());
  window.on("close", (event) => {
    const action = mainWindowCloseAction({
      platform: process.platform,
      keepLoaded: keepMainWindowLoaded(),
      fullScreen: window.isFullScreen(),
    });
    if (action === "close") return;
    event.preventDefault();
    if (action === "hide") window.hide();
    else {
      // Hiding a full-screen window leaves its empty Space on screen.
      window.once("leave-full-screen", () => window.hide());
      window.setFullScreen(false);
    }
  });
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });

  await window.loadURL(url);
  return window;
}

export function getMainWindow(): BrowserWindow | null {
  return mainWindow;
}

const MAIN_ROUTES = [
  "/",
  "/agenda",
  "/tasks",
  "/reminders",
  "/calendar",
  "/mail",
  "/assistant",
  "/review",
  "/notes",
];
export type MainRoute =
  | "/"
  | "/agenda"
  | "/tasks"
  | "/reminders"
  | "/calendar"
  | "/mail"
  | "/assistant"
  | "/review"
  | "/notes";
export interface MainNavigation {
  /** The view to show; when absent the dashboard stays where it is. */
  to?: MainRoute;
  prompt?: string;
  /** An agenda item to select, and the day (YYYY-MM-DD) it is listed under. */
  item?: string;
  date?: string;
  /** Also opens the first-run welcome over the view (Help → Welcome to DayBoard…). */
  welcome?: true;
  /** Also opens What's New for the running version (Help → What's New in DayBoard…). */
  whatsNew?: true;
}

export function isMainRoute(value: unknown): value is MainRoute {
  return typeof value === "string" && MAIN_ROUTES.includes(value);
}

let pendingNavigation: MainNavigation | null = null;

/** A main window opened for a navigation reads it once its renderer is ready. */
export function takePendingNavigation(): MainNavigation | null {
  const navigation = pendingNavigation;
  pendingNavigation = null;
  return navigation;
}

/** Brings the dashboard forward from a panel or notification, optionally at a view. */
export async function focusMainWindow(navigation?: MainNavigation): Promise<void> {
  const existing = mainWindow && !mainWindow.isDestroyed() ? mainWindow : null;
  if (navigation && !existing) pendingNavigation = navigation;
  const window = existing ?? (await createMainWindow());
  if (window.isMinimized()) window.restore();
  app.focus({ steal: true });
  window.show();
  window.focus();
  if (navigation && existing) ipcMain.broadcast("app:navigate", navigation);
}

export async function openSettingsWindow(tab?: SettingsTab): Promise<BrowserWindow> {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    if (tab) ipcMain.broadcast("settings:selectTab", { tab });
    settingsWindow.show();
    return settingsWindow;
  }

  const window = new BrowserWindow({
    width: 820,
    height: 740,
    minWidth: 620,
    minHeight: 420,
    title: "Settings",
    show: false,
    center: true,
    webPreferences: secureWebPreferences(),
  });
  settingsWindow = window;
  const url = entryUrl("settings-window.html");
  hardenWindow(window, url);

  window.once("ready-to-show", () => window.show());
  window.on("closed", () => {
    if (settingsWindow === window) settingsWindow = null;
  });

  await window.loadURL(tab ? `${url}#${tab}` : url);
  return window;
}

export function getSettingsWindow(): BrowserWindow | null {
  return settingsWindow;
}

export function setupApplicationMenu(options: {
  checkForUpdates: () => Promise<unknown>;
  openQuickCapture: () => void;
  openMenuBarAgenda: () => void;
}): void {
  const menu = Menu.buildFromTemplate([
    {
      label: "DayBoard",
      submenu: [
        { role: "about" },
        {
          label: "Check for Updates…",
          id: "check-updates",
          click: () => {
            void options
              .checkForUpdates()
              .catch((error) => logger.warn("updates", "Could not check for updates", error));
          },
        },
        { type: "separator" },
        {
          label: "Settings…",
          accelerator: "Command+,",
          click: () => void openSettingsWindow(),
        },
        { type: "separator" },
        { role: "services" },
        { type: "separator" },
        { role: "hide" },
        { role: "hideOthers" },
        { role: "unhide" },
        { type: "separator" },
        { role: "quit" },
      ],
    },
    {
      label: "File",
      submenu: [
        // No accelerator: macOS ignores registerAccelerator: false, and a menu key equivalent
        // would fire while Settings records a new global shortcut.
        {
          label: "Quick Capture…",
          id: "quick-capture",
          click: () => options.openQuickCapture(),
        },
        // Keyboard and VoiceOver route to the menu-bar panel, which is otherwise click-only.
        {
          label: "Menu Bar Agenda",
          id: "menubar-agenda",
          click: () => options.openMenuBarAgenda(),
        },
        { type: "separator" },
        {
          label: "New Tab",
          id: "new-tab",
          accelerator: "Command+T",
          click: () => {
            // A dashboard that had to be reopened already starts on a fresh tab.
            const reopened = !mainWindow || mainWindow.isDestroyed();
            void focusMainWindow()
              .then(() => {
                if (!reopened) ipcMain.broadcast("tabs:command", { action: "new" });
              })
              .catch((error) => logger.warn("window", "Could not open a new tab", error));
          },
        },
        {
          label: "Close",
          id: "close",
          accelerator: "Command+W",
          click: closeFocusedWindow,
        },
      ],
    },
    { role: "editMenu" },
    { role: "viewMenu" },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        {
          label: "Welcome to DayBoard…",
          id: "welcome",
          click: () => {
            void focusMainWindow({ to: "/", welcome: true }).catch((error) =>
              logger.warn("welcome", "Could not open the welcome", error),
            );
          },
        },
        {
          label: "What’s New in DayBoard…",
          id: "whats-new",
          click: () => {
            void focusMainWindow({ whatsNew: true }).catch((error) =>
              logger.warn("whats-new", "Could not open What's New", error),
            );
          },
        },
        { type: "separator" },
        {
          label: "Send Feedback…",
          id: "send-feedback",
          click: () => void openFeedbackEmail().catch(showFeedbackAddress),
        },
        // Mail.app takes mailto: even with no account set up, so webmail users need the address.
        {
          label: "Copy Feedback Address",
          id: "copy-feedback-address",
          click: copyFeedbackAddress,
        },
        { type: "separator" },
        {
          label: "Open Source Licenses…",
          click: () => {
            const file = app.isPackaged
              ? path.join(process.resourcesPath, "third-party-notices.txt")
              : path.join(app.getAppPath(), "out", "third-party-notices.txt");
            void shell
              .openPath(file)
              .then((error) => {
                if (error)
                  dialog.showErrorBox(
                    "Could not open licenses",
                    "The bundled license file could not be opened.",
                  );
              })
              .catch((error) => logger.warn("licenses", "Could not open licenses", error));
          },
        },
        {
          label: "DayBoard on GitHub",
          click: () => void shell.openExternal("https://github.com/miles-chu10/dayboard"),
        },
      ],
    },
  ]);
  Menu.setApplicationMenu(menu);
}

/** If macOS can't open the mailto: link at all, give the address so it can go in webmail. */
function showFeedbackAddress(error: unknown): void {
  logger.warn("feedback", "Could not open a new email", error);
  void dialog
    .showMessageBox({
      type: "info",
      message: "Send feedback by email",
      detail: `DayBoard couldn't open your mail app. Email ${FEEDBACK_EMAIL} with what happened and your DayBoard and macOS versions.`,
      buttons: ["Copy Address", "OK"],
      defaultId: 0,
      cancelId: 1,
    })
    .then(({ response }) => {
      if (response === 0) copyFeedbackAddress();
    });
}

/**
 * Acquires the macOS single-instance lock. Returns false (and quits the app) when another
 * instance already holds it; the caller should stop its startup sequence in that case.
 */
export function acquireSingleInstanceLock(): boolean {
  const acquired = app.requestSingleInstanceLock();
  if (!acquired) {
    logger.info("window", "Another DayBoard instance is already running; quitting.");
    app.quit();
    return false;
  }
  app.on("second-instance", () => {
    const window = mainWindow;
    if (window && !window.isDestroyed()) {
      if (window.isMinimized()) window.restore();
      window.show();
      window.focus();
    } else {
      void createMainWindow();
    }
  });
  return true;
}
