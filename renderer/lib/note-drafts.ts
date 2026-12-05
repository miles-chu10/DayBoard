const drafts = new Set<() => Promise<boolean>>();

export function registerNoteDraft(flush: () => Promise<boolean>): () => void {
  drafts.add(flush);
  return () => {
    drafts.delete(flush);
  };
}

export function listenForNoteDraftFlush(): () => void {
  return window.dayboard.ipc.onNotification("notes:flushRequested", (id) => {
    if (typeof id !== "string") return;
    void Promise.allSettled([...drafts].map((flush) => flush()))
      .then((results) =>
        window.dayboard.ipc.invoke("notes:flushFinished", {
          id,
          saved: results.every((result) => result.status === "fulfilled" && result.value),
        }),
      )
      .catch((error: unknown) => console.error("Could not report Notes save status", error));
  });
}
