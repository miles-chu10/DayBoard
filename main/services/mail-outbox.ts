import { randomUUID } from "node:crypto";

/** `refused` lists addresses the server turned away from an email that went to the others. */
export type SendResult = { ok: true; refused?: string[] } | { ok: false; error: string };

/** Thrown by `drain` when an email it had to send did not go out. */
export class MailNotSentError extends Error {
  constructor(readonly failures: string[]) {
    super(
      failures.length === 1
        ? `An email couldn't be sent: ${failures[0]}`
        : `${failures.length} emails couldn't be sent: ${failures[0]}`,
    );
    this.name = "MailNotSentError";
  }
}

interface Timers {
  setTimeout: (callback: () => void, ms: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  now: () => number;
}

const systemTimers: Timers = {
  setTimeout: (callback, ms) => setTimeout(callback, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

/**
 * Holds each outgoing email for an undo window, then sends it. Cancel stops one that hasn't gone;
 * drain sends everything still held at once and throws when one fails, so quitting never
 * silently drops an email.
 */
export function createOutbox<T>(options: {
  send: (payload: T) => Promise<string[] | void>;
  onResult: (id: string, result: SendResult) => void;
  timers?: Timers;
}) {
  const timers = options.timers ?? systemTimers;
  const held = new Map<string, { payload: T; handle: unknown }>();
  const inFlight = new Set<Promise<SendResult>>();
  const failed: string[] = [];

  function dispatch(id: string): Promise<SendResult> | undefined {
    const entry = held.get(id);
    if (!entry) return undefined;
    held.delete(id);
    timers.clearTimeout(entry.handle);
    const sending: Promise<SendResult> = options.send(entry.payload).then(
      (refused): SendResult => (refused?.length ? { ok: true, refused } : { ok: true }),
      (error: unknown): SendResult => ({
        ok: false,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    inFlight.add(sending);
    void sending.then((result) => {
      inFlight.delete(sending);
      if (!result.ok) failed.push(result.error);
      options.onResult(id, result);
    });
    return sending;
  }

  /** The emails that failed after an earlier `failureCount`, if any did. */
  function failureSince(count: number): MailNotSentError | undefined {
    const failures = failed.slice(count);
    return failures.length ? new MailNotSentError(failures) : undefined;
  }

  return {
    /** Holds `payload` for `delayMs`; with no delay it sends now and resolves with the result. */
    queue(payload: T, delayMs: number): { id: string; sendAt: number; sent?: Promise<SendResult> } {
      const id = randomUUID();
      const delay = Math.max(0, Math.floor(delayMs));
      held.set(id, { payload, handle: undefined });
      if (!delay) return { id, sendAt: timers.now(), sent: dispatch(id) };
      held.get(id)!.handle = timers.setTimeout(() => void dispatch(id), delay);
      return { id, sendAt: timers.now() + delay };
    },
    /** True when the email was still held and won't be sent. */
    cancel(id: string): boolean {
      const entry = held.get(id);
      if (!entry) return false;
      timers.clearTimeout(entry.handle);
      held.delete(id);
      return true;
    },
    /** Pass an earlier `failureCount` to also report emails that failed since then. */
    async drain(since = failed.length): Promise<void> {
      for (const id of [...held.keys()]) dispatch(id);
      await Promise.all([...inFlight]);
      const failure = failureSince(since);
      if (failure) throw failure;
    },
    failureCount: () => failed.length,
    failureSince,
    held: () => held.size,
    unsent: () => held.size + inFlight.size,
  };
}
