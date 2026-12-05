import { randomUUID } from "node:crypto";
import type { WebContents } from "electron";
import { BridgeChannel } from "../../shared/bridge-protocol.js";
import { ipcMain } from "../platform/index.js";
import { getMainWindow } from "../window.js";

let pending:
  | {
      id: string;
      contents: WebContents;
      finish: (saved: boolean) => void;
    }
  | undefined;
let inFlight: Promise<void> | undefined;

export function registerNoteDraftHandlers(): void {
  ipcMain.handle("notes:flushFinished", (event, payload: unknown) => {
    const request = pending;
    if (
      !request ||
      event.sender !== request.contents ||
      !payload ||
      typeof payload !== "object" ||
      !("id" in payload) ||
      payload.id !== request.id ||
      !("saved" in payload) ||
      typeof payload.saved !== "boolean"
    )
      return;
    request.finish(payload.saved);
  });
}

export function flushRendererNoteDrafts(): Promise<void> {
  return (inFlight ??= requestDraftFlush().finally(() => {
    inFlight = undefined;
  }));
}

async function requestDraftFlush(): Promise<void> {
  const window = getMainWindow();
  if (!window || window.isDestroyed()) return;
  const contents = window.webContents;
  if (contents.isDestroyed() || !contents.getURL()) return;

  const id = randomUUID();
  await new Promise<void>((resolve, reject) => {
    function finish(error?: Error) {
      clearTimeout(timeout);
      contents.removeListener("destroyed", onDestroyed);
      pending = undefined;
      if (error) reject(error);
      else resolve();
    }

    const onDestroyed = () => finish(new Error("The Notes editor closed before replying."));
    const timeout = setTimeout(
      () => finish(new Error("The Notes editor did not finish saving.")),
      2_500,
    );
    contents.once("destroyed", onDestroyed);
    pending = {
      id,
      contents,
      finish: (saved) => finish(saved ? undefined : new Error("A note could not be saved.")),
    };
    try {
      contents.send(BridgeChannel.notification, { channel: "notes:flushRequested", params: id });
    } catch {
      finish(new Error("The Notes editor could not be reached."));
    }
  });
}
