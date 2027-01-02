// Sending mail through a held outbox (so Undo can stop it), and snoozes and follow-ups.

import * as path from "node:path";

import { app, ipcMain, logger } from "../platform/index.js";
import { assertNotDemo, demoSubscriptionMessages, isDemoMode } from "../services/demo-data.js";
import { readJsonFile, writeFileAtomic } from "../services/file-store.js";
import { MAX_BODY, parseRecipients, replySubject } from "../services/mail-compose.js";
import { createOutbox, type MailNotSentError } from "../services/mail-outbox.js";
import {
  groupSubscriptions,
  parseMailto,
  postOneClick,
  resolveOneClickTarget,
  type Subscription,
  type UnsubscribeMethod,
} from "../services/mail-subscriptions.js";
import {
  createMailSchedule,
  type MailScheduleEntry,
  type MailScheduleKind,
} from "../services/mail-schedule.js";
import {
  canFindLater,
  getReplyContext,
  listSubscriptionMessages,
  modifyMessage,
  otherMailScope,
  sendMail,
  threadHasReplyAfter,
} from "../services/mail-service.js";
import { trackPendingWrite } from "../services/pending-writes.js";
import { getSettings } from "../services/settings-store.js";
import type { MailSendRequest, MailSendResult, MailSendTicket } from "../shared-types.js";
import { getAccountsStatus, onAccountsChanged, requireAgendaScope } from "./productivity.js";

/** Message-IDs have no length limit in practice, so this only stops nonsense. */
const MAX_MAIL_ID = 1200;
const DAY = 24 * 60 * 60 * 1000;

function object(value: unknown, channel: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new Error(`${channel}: expected an object payload`);
  return value as Record<string, unknown>;
}

function text(input: Record<string, unknown>, key: string, channel: string, max: number): string {
  const value = input[key] ?? "";
  if (typeof value !== "string") throw new Error(`${channel}: "${key}" must be text`);
  if (value.length > max) throw new Error(`${channel}: "${key}" is too long`);
  return value;
}

function required(input: Record<string, unknown>, key: string, channel: string, max = 200) {
  const value = text(input, key, channel, max).trim();
  if (!value) throw new Error(`${channel}: "${key}" is required`);
  return value;
}

/** The account mail is sent from and scheduled in. Gmail shares the signed-in account's scope. */
async function requireMailScope(): Promise<string> {
  // Checked first, since it refuses while an account is being changed.
  const scope = await requireAgendaScope();
  return (await otherMailScope()) ?? scope;
}

/** Validates the renderer's request; recipients are checked now so mistakes fail before Undo. */
export function parseSendRequest(payload: unknown): MailSendRequest {
  const channel = "mail:send";
  const input = object(payload, channel);
  const body = text(input, "body", channel, MAX_BODY);
  if (!body.trim()) throw new Error("Write a message first");
  const cc = text(input, "cc", channel, 5000);
  if (cc) parseRecipients(cc, "Cc");
  const expectedScope = required(input, "expectedScope", channel, 400);
  if (input.kind === "reply") {
    const id = text(input, "id", channel, MAX_MAIL_ID);
    if (!id) throw new Error(`${channel}: "id" is required`);
    return { kind: "reply", id, body, expectedScope, ...(cc ? { cc } : {}) };
  }
  if (input.kind !== "new") throw new Error(`${channel}: "kind" must be "reply" or "new"`);
  const to = text(input, "to", channel, 5000);
  if (!parseRecipients(to, "To").length) throw new Error("Add at least one recipient");
  const subject = text(input, "subject", channel, 900);
  return { kind: "new", to, subject, body, expectedScope, ...(cc ? { cc } : {}) };
}

async function send(request: MailSendRequest): Promise<string[]> {
  const cc = request.cc ? parseRecipients(request.cc, "Cc") : undefined;
  if (request.kind === "new") {
    return sendMail({
      to: parseRecipients(request.to, "To"),
      cc,
      subject: request.subject,
      body: request.body,
    });
  }
  const context = await getReplyContext(request.id);
  return sendMail({
    to: parseRecipients(context.to, "To"),
    cc,
    subject: replySubject(context.subject),
    body: request.body,
    inReplyTo: context.messageId || undefined,
    references: context.references || undefined,
  });
}

/** A held email keeps the account it was written in, so a later sign-in can't send it. */
interface HeldMail {
  request: MailSendRequest;
  scope: string;
}

const outbox = createOutbox<HeldMail>({
  // Checked inside the tracked write, which an account change can't overlap.
  send: ({ request, scope }) =>
    trackPendingWrite(async () => {
      if ((await requireMailScope()) !== scope)
        throw new Error(
          "Your email account changed before this email went out, so it wasn't sent.",
        );
      return send(request);
    }),
  onResult: (id, result) => {
    if (!result.ok) logger.error("mail", "mail:send failed", result.error);
    else ipcMain.broadcast("data:changed", { source: "mail" });
    ipcMain.broadcast("mail:sendResult", {
      id,
      ...result,
    } satisfies MailSendResult);
  },
});

const dueListeners = new Set<(entry: MailScheduleEntry) => void>();

/** Notifications subscribe here: a snoozed email came back, or nobody replied in time. */
export function onMailDue(listener: (entry: MailScheduleEntry) => void): () => void {
  dueListeners.add(listener);
  return () => dueListeners.delete(listener);
}

const scheduleFile = () =>
  path.join(
    app.getPath("userData"),
    isDemoMode() ? "demo-mail-schedule.json" : "mail-schedule.json",
  );

export const mailSchedule = createMailSchedule({
  // A damaged file is kept as a copy before the schedule starts over; a failed read throws.
  read: async () => {
    const value = await readJsonFile(scheduleFile(), (copy, error) =>
      logger.error("mail", `The mail schedule was unreadable; kept a copy at ${copy}`, error),
    );
    return value === null ? null : JSON.stringify(value);
  },
  write: (contents) => writeFileAtomic(scheduleFile(), contents),
  scope: requireMailScope,
  now: () => Date.now(),
  unsnooze: (entry) =>
    trackPendingWrite(() => modifyMessage(entry.messageId, [], ["INBOX", "UNREAD"])),
  hasReply: async (entry) =>
    threadHasReplyAfter(
      entry.threadId,
      entry.createdAt,
      (await getAccountsStatus()).google.email ?? null,
    ),
  onChange: () => {
    ipcMain.broadcast("mail:scheduleChanged", {});
    ipcMain.broadcast("data:changed", { source: "mail" });
  },
  onDue: (entry) => {
    for (const listener of dueListeners) listener(entry);
  },
});

/** Sends every email still in its undo window; quitting runs this before the app exits. */
export function heldMailCount(): number {
  return outbox.held();
}

/** True while an email is held for Undo or being sent. */
export function hasUnsentMail(): boolean {
  return outbox.unsent() > 0;
}

/** Emails that have failed to send so far: the starting point for the two functions below. */
export function mailFailureCount(): number {
  return outbox.failureCount();
}

export function mailFailureSince(count: number): MailNotSentError | undefined {
  return outbox.failureSince(count);
}

export async function drainMailOutbox(failuresSince?: number): Promise<void> {
  await outbox.drain(failuresSince);
  await mailSchedule.drain();
}

function scheduleEntry(
  input: Record<string, unknown>,
  channel: string,
  kind: MailScheduleKind,
  dueAt: number,
): MailScheduleEntry {
  return {
    kind,
    messageId: required(input, "messageId", channel, MAX_MAIL_ID),
    threadId: required(input, "threadId", channel, MAX_MAIL_ID),
    subject: text(input, "subject", channel, 1000).slice(0, 300),
    from: text(input, "from", channel, 500).slice(0, 200),
    fromEmail: text(input, "fromEmail", channel, 320),
    createdAt: Date.now(),
    dueAt,
  };
}

const SUBSCRIPTION_TTL = 6 * 60 * 60 * 1000;
let subscriptions: { scope: string; at: number; list: Subscription[] } | null = null;
// Senders unsubscribed this session, hidden until the next scan shows they stopped writing.
const unsubscribed = new Set<string>();

type UnsubscribeResult = { method: "one-click" | "email" } | { method: "browser"; url: string };

/** Tries RFC 8058 one-click first, then an unsubscribe email, then hands back a page to open. */
async function unsubscribe(
  method: UnsubscribeMethod,
  senderEmail: string,
  scope: string,
): Promise<UnsubscribeResult> {
  const oneClick = method.oneClick ? await resolveOneClickTarget(method.oneClick) : null;
  if (oneClick) {
    try {
      // The connection is pinned to the checked address, and redirects aren't followed.
      const status = await postOneClick(oneClick);
      if (status >= 200 && status < 300) return { method: "one-click" };
      logger.warn("mail", `one-click unsubscribe answered ${status}`);
    } catch (error) {
      logger.warn("mail", "one-click unsubscribe failed", error);
    }
  }
  const mailto = method.mailto ? parseMailto(method.mailto, senderEmail) : null;
  const rejectedMailto = method.mailto !== undefined && !mailto;
  if (rejectedMailto)
    logger.warn(
      "mail",
      "unsubscribe email address was rejected because it isn't on the sender's domain",
    );
  if (mailto) {
    await trackPendingWrite(async () => {
      // The one-click attempt takes a while, and the list belongs to the account it came from.
      if ((await requireMailScope()) !== scope)
        throw new Error("Your email account changed, so the unsubscribe email wasn't sent.");
      await sendMail({
        to: [mailto.to],
        subject: mailto.subject,
        body: mailto.body,
      });
    });
    return { method: "email" };
  }
  const page = method.url ?? method.oneClick;
  if (page && /^https:\/\//i.test(page)) return { method: "browser", url: page };
  if (rejectedMailto)
    throw new Error(
      "This sender's unsubscribe address isn't on its own domain, so DayBoard didn't send an email. Unsubscribe from the newsletter itself.",
    );
  throw new Error("This sender doesn't offer a way to unsubscribe.");
}

export function registerMailHandlers(): void {
  ipcMain.handle("mail:send", async (_event, payload: unknown): Promise<MailSendTicket> => {
    assertNotDemo("mail:send");
    const request = parseSendRequest(payload);
    const scope = await requireMailScope();
    // The account can change while a draft is open; it must not go out from the new one.
    if (request.expectedScope !== scope)
      throw new Error(
        "Your email account changed while you were writing, so this email wasn't sent.",
      );
    const delay = (await getSettings()).mail.undoSendSeconds * 1000;
    const ticket = outbox.queue({ request, scope }, delay);
    const result = await ticket.sent;
    if (result && !result.ok) throw new Error(result.error);
    return {
      id: ticket.id,
      sendAt: ticket.sendAt,
      held: !ticket.sent,
      ...(result?.refused ? { refused: result.refused } : {}),
    };
  });

  ipcMain.handle("mail:cancelSend", (_event, payload: unknown) => {
    const id = text(object(payload, "mail:cancelSend"), "id", "mail:cancelSend", 100);
    return { cancelled: outbox.cancel(id) };
  });

  ipcMain.handle("mail:schedule", () => mailSchedule.list());

  ipcMain.handle("mail:snooze", async (_event, payload: unknown) => {
    const channel = "mail:snooze";
    assertNotDemo(channel);
    const input = object(payload, channel);
    const until = input.until;
    const now = Date.now();
    if (typeof until !== "number" || !Number.isFinite(until) || until < now + 60_000)
      throw new Error(`${channel}: pick a time in the future`);
    if (until > now + 366 * DAY) throw new Error(`${channel}: snooze for at most a year`);
    const entry = scheduleEntry(input, channel, "snooze", until);
    if (!(await canFindLater(entry.messageId)))
      throw new Error(
        "Your email server can't find this email again once it leaves the inbox, so DayBoard can't snooze it.",
      );
    // Record the return time first: an archived email with no saved entry would never come back.
    const previous = (await mailSchedule.list()).find(
      (item) => item.kind === "snooze" && item.messageId === entry.messageId,
    );
    await mailSchedule.add(entry);
    try {
      await trackPendingWrite(() => modifyMessage(entry.messageId, ["INBOX"]));
    } catch (error) {
      // The email stayed in the inbox, so put the schedule back the way it was.
      await (
        previous ? mailSchedule.add(previous) : mailSchedule.remove("snooze", entry.messageId)
      ).catch((undo: unknown) => logger.warn("mail", "Could not undo a failed snooze", undo));
      throw error;
    }
    return entry;
  });

  ipcMain.handle("mail:unsnooze", async (_event, payload: unknown) => {
    const channel = "mail:unsnooze";
    assertNotDemo(channel);
    const messageId = required(object(payload, channel), "messageId", channel, MAX_MAIL_ID);
    await trackPendingWrite(() => modifyMessage(messageId, [], ["INBOX"]));
    return { removed: Boolean(await mailSchedule.remove("snooze", messageId)) };
  });

  ipcMain.handle("mail:followUp", async (_event, payload: unknown) => {
    const channel = "mail:followUp";
    const input = object(payload, channel);
    const days = input.days;
    if (typeof days !== "number" || !Number.isInteger(days) || days < 1 || days > 30)
      throw new Error(`${channel}: "days" must be 1 to 30`);
    const entry = scheduleEntry(input, channel, "follow-up", Date.now() + days * DAY);
    if (!isDemoMode() && !(await canFindLater(entry.messageId)))
      throw new Error(
        "DayBoard can't look for replies to this email on your email server, so it can't follow up.",
      );
    await mailSchedule.add(entry);
    return entry;
  });

  ipcMain.handle("mail:cancelFollowUp", async (_event, payload: unknown) => {
    const channel = "mail:cancelFollowUp";
    const messageId = required(object(payload, channel), "messageId", channel, MAX_MAIL_ID);
    return {
      removed: Boolean(await mailSchedule.remove("follow-up", messageId)),
    };
  });

  ipcMain.handle("mail:subscriptions", async (_event, payload: unknown) => {
    const refresh =
      typeof payload === "object" && payload !== null && "refresh" in payload
        ? (payload as { refresh?: unknown }).refresh === true
        : false;
    const scope = isDemoMode() ? "demo" : await requireMailScope();
    if (
      refresh ||
      subscriptions?.scope !== scope ||
      Date.now() - subscriptions.at > SUBSCRIPTION_TTL
    ) {
      const messages = isDemoMode() ? demoSubscriptionMessages() : await listSubscriptionMessages();
      subscriptions = {
        scope,
        at: Date.now(),
        list: groupSubscriptions(messages),
      };
    }
    return {
      scannedAt: subscriptions.at,
      subscriptions: subscriptions.list.filter(
        (item) => !unsubscribed.has(`${scope}:${item.email}`),
      ),
    };
  });

  ipcMain.handle("mail:unsubscribe", async (_event, payload: unknown) => {
    const channel = "mail:unsubscribe";
    assertNotDemo(channel);
    const email = required(object(payload, channel), "email", channel, 320).toLowerCase();
    const scope = await requireMailScope();
    const sender =
      subscriptions?.scope === scope
        ? subscriptions.list.find((item) => item.email === email)
        : undefined;
    if (!sender) throw new Error("Refresh the list and try again.");
    const result = await unsubscribe(sender.unsubscribe, sender.email, scope);
    if (result.method !== "browser") unsubscribed.add(`${scope}:${email}`);
    return result;
  });

  onAccountsChanged(() => {
    subscriptions = null;
    void mailSchedule.reload().catch(() => undefined);
  });
  // Demo data never reaches a mailbox, so its follow-ups are kept but never checked.
  if (!isDemoMode())
    void mailSchedule.start().catch((error) => logger.warn("mail", "schedule check failed", error));
}
