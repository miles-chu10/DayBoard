/**
 * The native helper was given a request and never answered: it timed out, exited, or its input
 * failed. A change it was making may still have been saved. Any other failure means it wasn't.
 */
export class NoReplyError extends Error {
  override name = "NoReplyError";

  constructor(cause: Error) {
    super(cause.message, { cause });
  }
}
