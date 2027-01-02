interface InstallPreparationOptions {
  flushNotes: () => Promise<void>;
  /** Stops new work and waits for running work to finish. */
  drainOperations: () => Promise<void>;
  /** Keeps new work out from here on, including after unfinished work was accepted. */
  closeGate: () => void;
  /** Sends held emails and finishes saving changes. */
  drainWrites: () => Promise<void>;
  /** Why an email hasn't gone out, if one hasn't. Checked when `drainWrites` takes too long. */
  mailProblem: () => unknown;
  /** Asked when work did not finish; true installs anyway. */
  confirmUnfinished: (error: unknown) => Promise<boolean>;
  /** Lets the app take new work again after the install is called off. */
  resume: () => void;
  timeoutMs?: number;
}

/** The Notes editor still holds changes, which installing now would lose. */
export class NotesNotSavedError extends Error {
  constructor(cause: unknown) {
    super("A note could not be saved.", { cause });
    this.name = "NotesNotSavedError";
  }
}

/** An email hasn't finished sending, so closing the app now could stop it. */
export class MailStillSendingError extends Error {
  constructor() {
    super("An email is still being sent.");
    this.name = "MailStillSendingError";
  }
}

class StillSavingError extends Error {}

async function withTimeout(task: Promise<void>, timeoutMs: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      task,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new StillSavingError("Changes are still saving.")),
          timeoutMs,
        );
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Gets DayBoard ready for the relaunch an update needs. Work that won't finish gets a question
 * instead of a failed install, which the person could only answer by clicking Install again.
 */
export function createInstallPreparation({
  flushNotes,
  drainOperations,
  closeGate,
  drainWrites,
  mailProblem,
  confirmUnfinished,
  resume,
  timeoutMs = 15_000,
}: InstallPreparationOptions) {
  /** `signal` aborts when the update itself fails, so nothing more is asked or sent. */
  return async (signal?: AbortSignal): Promise<void> => {
    /** Runs one step; resolves true when it didn't finish and the person installs anyway. */
    async function finish(
      task: () => Promise<void>,
      { accepted = false, describe = (error: unknown) => error } = {},
    ): Promise<boolean> {
      let unfinished = false;
      try {
        await withTimeout(task(), timeoutMs);
      } catch (cause) {
        signal?.throwIfAborted();
        const error = describe(cause);
        // The same stuck work was already accepted in an earlier step.
        if (!(accepted && error instanceof StillSavingError) && !(await confirmUnfinished(error)))
          throw error;
        unfinished = true;
      }
      signal?.throwIfAborted();
      return unfinished;
    }

    try {
      await finish(flushNotes, { describe: (error) => new NotesNotSavedError(error) });
      const accepted = await finish(drainOperations);
      closeGate();
      // Only once the install is going ahead: this sends emails still inside their Undo time.
      await finish(drainWrites, {
        accepted,
        describe: (error) => (error instanceof StillSavingError ? (mailProblem() ?? error) : error),
      });
    } catch (error) {
      resume();
      throw error;
    }
  };
}
