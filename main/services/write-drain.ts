import { MailStillSendingError } from "./install-preparation.js";

interface WriteDrainOptions {
  /** Sends held emails, and throws if one failed after `since`. */
  drainMail: (since: number) => Promise<void>;
  /** Emails that have failed to send so far. */
  mailFailureCount: () => number;
  mailFailureSince: (since: number) => Error | undefined;
  /** True while an email is held for Undo or being sent. */
  hasUnsentMail: () => boolean;
  /** Run one after another once the emails are done. One that fails doesn't stop the rest. */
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
  hasUnsentMail,
  saves,
}: WriteDrainOptions) {
  let since = 0;

  return {
    /**
     * Call when the person asks to close the app, before anything else is waited for. Pass an
     * earlier `mailFailureCount` to also report emails that failed since then.
     */
    begin(from = mailFailureCount()): void {
      since = from;
    },
    /** Why an email hasn't gone out, if one hasn't. Check it when `drain` takes too long. */
    mailProblem: (): Error | undefined =>
      mailFailureSince(since) ?? (hasUnsentMail() ? new MailStillSendingError() : undefined),
    async drain(): Promise<void> {
      // Held emails go out now (their sends are pending writes the saves wait for). A failure is
      // thrown after the saves finish, so closing anyway still loses nothing else.
      let problem: { error: unknown } | undefined;
      try {
        await drainMail(since);
      } catch (error) {
        problem = { error };
      }
      for (const save of saves) {
        try {
          await save();
        } catch (error) {
          problem ??= { error };
        }
      }
      const failure = mailFailureSince(since);
      if (failure) throw failure;
      if (problem) throw problem.error;
    },
  };
}
