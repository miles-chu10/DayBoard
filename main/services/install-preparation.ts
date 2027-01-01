interface InstallPreparationOptions {
  flushNotes: () => Promise<void>;
  /** Stops new work and waits for running work to finish. */
  drainOperations: () => Promise<void>;
  /** Sends held emails and finishes saving changes. */
  drainWrites: () => Promise<void>;
  /** Asked when work did not finish; true installs anyway. */
  confirmUnfinished: (error: unknown) => Promise<boolean>;
  /** Lets the app take new work again after the install is called off. */
  resume: () => void;
  timeoutMs?: number;
}

/**
 * Gets DayBoard ready for the relaunch an update needs. Work that won't finish gets one question
 * instead of a failed install, which the person could only answer by clicking Install again.
 */
export function createInstallPreparation({
  flushNotes,
  drainOperations,
  drainWrites,
  confirmUnfinished,
  resume,
  timeoutMs = 15_000,
}: InstallPreparationOptions) {
  async function finish(task: () => Promise<void>): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        task(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("Changes are still saving.")), timeoutMs);
        }),
      ]);
    } catch (error) {
      if (!(await confirmUnfinished(error))) throw error;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return async (): Promise<void> => {
    try {
      await finish(async () => {
        try {
          await flushNotes();
        } finally {
          await drainOperations();
        }
      });
      // Only once the install is going ahead: this sends emails still inside their Undo time.
      await finish(drainWrites);
    } catch (error) {
      resume();
      throw error;
    }
  };
}
