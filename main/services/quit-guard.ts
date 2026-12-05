interface QuitEvent {
  preventDefault(): void;
}

interface SaveQuitOptions {
  drain: () => Promise<void>;
  confirmBeforeDrain?: () => Promise<boolean>;
  /** Attempted before the drain; a failure is reported without skipping the drain. */
  flushBeforeDrain?: () => Promise<void>;
  /** Asked when draining failed or timed out; gets what went wrong. */
  confirmUnfinished: (error: unknown) => Promise<boolean>;
  resumeQuit: () => void;
  isUpdateInstallReady?: () => boolean;
  onCancelled?: () => void;
  timeoutMs?: number;
}

/** Cancel native quit synchronously, then finish pending saves before requesting it again. */
export function createSaveQuitGuard({
  drain,
  confirmBeforeDrain = async () => true,
  flushBeforeDrain,
  confirmUnfinished,
  resumeQuit,
  isUpdateInstallReady = () => false,
  onCancelled = () => {},
  timeoutMs = 3_500,
}: SaveQuitOptions) {
  let ready = false;
  let waiting = false;

  async function finishSaves(): Promise<void> {
    try {
      if (flushBeforeDrain) await flushBeforeDrain();
    } finally {
      await drain();
    }
  }

  return async (event: QuitEvent): Promise<void> => {
    // The explicit update install already drained saves. Let Squirrel finish its own quit;
    // cancelling it and replacing it with app.quit() can interrupt the installation.
    if (isUpdateInstallReady()) return;
    if (ready) return;
    event.preventDefault();
    if (waiting) return;
    waiting = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      if (!(await confirmBeforeDrain())) return;
      try {
        await Promise.race([
          finishSaves(),
          new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error("Changes are still saving.")), timeoutMs);
          }),
        ]);
      } catch (error) {
        if (!(await confirmUnfinished(error))) return;
      } finally {
        if (timer) clearTimeout(timer);
      }
      ready = true;
      // Let the original cancelled native quit finish before sending another request.
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      resumeQuit();
    } finally {
      waiting = false;
      if (!ready) onCancelled();
    }
  };
}
