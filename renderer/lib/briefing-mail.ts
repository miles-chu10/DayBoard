// Picks the emails the daily briefing reads beyond their preview, and loads their text.

import type { MailItem } from "@main/shared-types";

import type { TriageMap } from "./triage-types";

/** How many of the latest emails the briefing lists. */
export const BRIEFING_MAIL = 15;
/** How many of those it reads beyond the preview. */
const MAX_READ = 5;
const LOAD_TIMEOUT_MS = 8_000;

/** Emails that need a reply first, then other unread ones triage didn't mark as ignorable. */
export function briefingMailIds(messages: MailItem[], triage: TriageMap): string[] {
  const latest = messages.slice(0, BRIEFING_MAIL);
  const needsReply = latest.filter((message) => triage[message.id]?.category === "needs-reply");
  const unread = latest.filter((message) => {
    const category = triage[message.id]?.category;
    return message.unread && category !== "needs-reply" && category !== "ignore";
  });
  return [...needsReply, ...unread].slice(0, MAX_READ).map((message) => message.id);
}

/**
 * Text by email ID. One that fails or is too slow is left out, so its preview is used instead. Gmail
 * runs one request at a time, so these go one by one: after Stop or the deadline, at most the read
 * under way is left ahead of whatever the user opens next.
 */
export async function loadBriefingMail(
  ids: string[],
  load: (id: string) => Promise<string>,
  signal?: AbortSignal,
  timeoutMs = LOAD_TIMEOUT_MS,
): Promise<Record<string, string>> {
  const loaded: Record<string, string> = {};
  const deadline = AbortSignal.timeout(timeoutMs);
  const ended = signal ? AbortSignal.any([signal, deadline]) : deadline;
  const over = new Promise<null>((resolve) => {
    ended.addEventListener("abort", () => resolve(null), { once: true });
  });
  for (const id of ids) {
    if (ended.aborted) break;
    // When a read fails, the preview stands in for it.
    const text = await Promise.race([load(id).catch(() => null), over]);
    if (text?.trim()) loaded[id] = text;
  }
  return loaded;
}
