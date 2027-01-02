interface WriteDrainOptions {
  /** Sends held emails, and throws if one failed after `since`. */
  drainMail: (since: number) => Promise<void>;
  /** Emails that have failed to send so far. */
  mailFailureCount: () => number;
  mailFailureSince: (since: number) => Error | undefined;
  /** Run one after another once the emails are done. */
  saves: Array<() => Promise<void>>;
}

/**
 * Finishes emails and saves for one way of closing the app. An email that fails after `begin`
 * reopens as a draft the person may never see, so it is reported ahead of any other problem.
 */
export function createWriteDrain({
  drainMail,
  mailFailureCount,
  mailFailureSince,
  saves,
}: WriteDrainOptions) {
  let since = 0;
  let mailError: unknown;
  const mailFailure = () => mailFailureSince(since) ?? mailError;

  return {
    /** Call when the person asks to close the app, before anything else is waited for. */
    begin(): void {
      since = mailFailureCount();
      mailError = undefined;
    },
    /** What went wrong with the emails so far, known before the other saves finish. */
    mailFailure,
    async drain(): Promise<void> {
      mailError = undefined;
      // Held emails go out now (their sends are pending writes the saves wait for). A failure is
      // thrown after the saves finish, so closing anyway still loses nothing else.
      await drainMail(since).catch((error: unknown) => {
        mailError = error;
      });
      try {
        for (const save of saves) await save();
      } catch (error) {
        throw mailFailure() ?? error;
      }
      const failure = mailFailure();
      if (failure) throw failure;
    },
  };
}
