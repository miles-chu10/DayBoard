// Email from any provider that still takes a password over IMAP and SMTP, such as IONOS, GoDaddy
// Professional Email, iCloud, Yahoo and Fastmail. It offers what gmail-imap.ts does without
// Gmail's extensions: "archive" moves an email to the Archive folder, and conversations are
// matched by their headers. IDs name the account and the Message-ID, so an email keeps its ID when
// it moves and is never mistaken for one in another account.

import { resolveMx } from "node:dns/promises";

import { ImapFlow, type FetchMessageObject, type ListResponse } from "imapflow";
import nodemailer from "nodemailer";

import {
  MAIL_PROVIDERS,
  MICROSOFT_UNSUPPORTED,
  unsupportedMail,
  type MailProviderId,
  type MailServer,
} from "../../shared/mail-providers.js";
import { logger } from "../platform/index.js";
import type { MailAccountStatus, MailItem } from "../shared-types.js";
import type { ReplyContext } from "./gmail-imap.js";
import { GoogleAuthError } from "./google-auth.js";
import {
  clearMailAccount,
  mailAccountScope,
  mailAccountTag,
  readMailAccount,
  saveMailAccount,
  type MailAccount,
  type MailAccountServer,
} from "./mail-account.js";
import {
  buildMessage,
  recipientAddress,
  replySubject,
  type ComposedMessage,
} from "./mail-compose.js";
import { internalTime, messageBody, newMessageId, snippets } from "./mail-fetch.js";
import type { SubscriptionMessage } from "./mail-subscriptions.js";
import { addressOf, formatAddress, parseHeaders } from "./mail-text.js";

const IDLE_LOGOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = 20_000;
const SOCKET_TIMEOUT_MS = 60_000;
const MX_TIMEOUT_MS = 3000;
const DAY_MS = 86_400_000;
const FOLDER_LIMIT = 12;
const RELATED_LIMIT = 8;
const RELATED_THREAD_LIMIT = 3;
/** Ports where a connection starts in the clear and must upgrade before signing in. */
const STARTTLS_PORTS = new Set([25, 143, 587, 1025, 1143, 2525]);
/** Login refusals about the server's state, not the password (RFC 5530). */
const TEMPORARY_REFUSALS = new Set(["UNAVAILABLE", "INUSE", "LIMIT", "SERVERBUG"]);
const GONE = "That email is no longer in your mailbox.";

/** The saved account whose password the server refused. A late answer can't reject a newer one. */
let rejected: MailAccount | null = null;

function notConnected(message: string): GoogleAuthError {
  return new GoogleAuthError("mail-not-connected", message);
}

function rejectedError(account: MailAccount): GoogleAuthError {
  return notConnected(`${account.email} stopped accepting its saved password. Connect it again.`);
}

async function activeAccount(): Promise<MailAccount> {
  const account = await readMailAccount();
  if (!account) throw notConnected("Connect your email in Settings to see it here.");
  if (rejected === account) throw rejectedError(account);
  return account;
}

export async function getMailAccountStatus(): Promise<MailAccountStatus> {
  const none = { connected: false, email: null, rejected: false, provider: null, scope: null };
  let account: MailAccount | null;
  try {
    account = await readMailAccount();
  } catch (error) {
    // Google and Reminders are read along with this status, so it must not fail them.
    logger.warn("mail", "Could not read the saved email account", error);
    return { ...none, unreadable: true };
  }
  return account
    ? {
        connected: rejected !== account,
        email: account.email,
        rejected: rejected === account,
        provider: account.provider,
        scope: mailAccountScope(account),
        imap: { host: account.imap.host, port: account.imap.port },
        smtp: { host: account.smtp.host, port: account.smtp.port },
        ...(account.smtp.user === account.email ? {} : { username: account.smtp.user }),
      }
    : none;
}

// ── Errors ──────────────────────────────────────────────────────────────

interface MailServerError {
  code?: string;
  authenticationFailed?: boolean;
  serverResponseCode?: string;
  responseCode?: number;
}

function isPasswordRefusal(error: unknown): boolean {
  const details = (error ?? {}) as MailServerError;
  if (details.code === "EAUTH") return !details.responseCode || details.responseCode >= 500;
  return (
    details.authenticationFailed === true &&
    !TEMPORARY_REFUSALS.has(details.serverResponseCode?.toUpperCase() ?? "")
  );
}

function isCertificateError(error: unknown): boolean {
  for (let current = error; current instanceof Error; current = current.cause) {
    const code = (current as MailServerError).code ?? "";
    if (/CERT|SELF_SIGNED|UNABLE_TO_(VERIFY|GET_ISSUER)/.test(code)) return true;
  }
  return false;
}

function connectionError(error: unknown, server: MailServer): Error {
  return new Error(
    isCertificateError(error)
      ? `${server.host} didn’t prove its identity, so DayBoard didn’t send your password. Check the server name.`
      : `Couldn’t connect securely to ${server.host}. Check your internet connection, the server name and the port.`,
    { cause: error },
  );
}

/** True when the address's domain delivers to Microsoft 365, which takes no passwords. */
async function usesMicrosoft(email: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const records = await Promise.race([
      resolveMx(email.slice(email.lastIndexOf("@") + 1)),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("MX lookup timed out")), MX_TIMEOUT_MS);
      }),
    ]);
    return records.some((record) =>
      /(\.mail\.protection\.outlook\.com|\.mx\.microsoft)\.?$/i.test(record.exchange),
    );
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

// ── Connection ──────────────────────────────────────────────────────────

interface Session {
  client: ImapFlow;
  account: MailAccount;
  folders: ListResponse[];
}

let session: Promise<Session> | null = null;
let current: ImapFlow | null = null;
let idleTimer: ReturnType<typeof setTimeout> | null = null;
let tail: Promise<unknown> = Promise.resolve();

function newClient(server: MailAccountServer, password: string): ImapFlow {
  const startTls = STARTTLS_PORTS.has(server.port);
  const client = new ImapFlow({
    host: server.host,
    port: server.port,
    secure: !startTls,
    ...(startTls ? { doSTARTTLS: true } : {}),
    auth: { user: server.user, pass: password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
  // A dropped socket emits "error"; the next call reconnects, so it must not crash the app.
  client.on("error", (error: unknown) => logger.warn("mail", "IMAP connection error", error));
  return client;
}

function newTransport(server: MailAccountServer, password: string) {
  const startTls = STARTTLS_PORTS.has(server.port);
  return nodemailer.createTransport({
    host: server.host,
    port: server.port,
    secure: !startTls,
    requireTLS: startTls,
    auth: { user: server.user, pass: password },
    connectionTimeout: CONNECT_TIMEOUT_MS,
    greetingTimeout: CONNECT_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
  });
}

async function openSession(account: MailAccount): Promise<Session> {
  const client = newClient(account.imap, account.password);
  try {
    await client.connect();
  } catch (error) {
    client.close();
    if (isPasswordRefusal(error)) {
      rejected = account;
      throw rejectedError(account);
    }
    throw new Error("Couldn’t reach your email server. Check your connection and try again.", {
      cause: error,
    });
  }
  let folders: ListResponse[];
  try {
    folders = (await client.list()).filter(
      (folder) => !folder.flags.has("\\Noselect") && !folder.flags.has("\\NonExistent"),
    );
  } catch (error) {
    client.close();
    throw error;
  }
  client.on("close", () => {
    if (current === client) dropSession();
  });
  current = client;
  return { client, account, folders };
}

function dropSession(): void {
  const closing = session;
  session = null;
  current = null;
  if (idleTimer) clearTimeout(idleTimer);
  idleTimer = null;
  void closing?.then((open) => open.client.logout()).catch(() => {});
}

async function sessionFor(account: MailAccount): Promise<Session> {
  if (session) {
    const open = await session.catch(() => null);
    if (open?.client.usable && open.account === account) return open;
    dropSession();
  }
  const opening = openSession(account);
  session = opening;
  opening.catch(() => {
    if (session === opening) session = null;
  });
  return opening;
}

/**
 * Runs one operation on the shared IMAP connection, one at a time. A read retries once on a
 * fresh connection, since servers drop sockets that sat idle or crossed a network change.
 */
function withMailbox<T>(mode: "read" | "write", run: (session: Session) => Promise<T>): Promise<T> {
  const attempt = async (retry: boolean): Promise<T> => {
    const account = await activeAccount();
    const open = await sessionFor(account);
    if (idleTimer) clearTimeout(idleTimer);
    try {
      return await run(open);
    } catch (error) {
      if (error instanceof GoogleAuthError) throw error;
      if (!open.client.usable) {
        dropSession();
        if (retry) return attempt(false);
      }
      throw error;
    } finally {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = setTimeout(dropSession, IDLE_LOGOUT_MS);
    }
  };
  const queued = tail.then(
    () => attempt(mode === "read"),
    () => attempt(mode === "read"),
  );
  tail = queued.catch(() => undefined);
  return queued;
}

async function inFolder<T>(
  { client }: Session,
  path: string,
  readOnly: boolean,
  run: () => Promise<T>,
): Promise<T> {
  const lock = await client.getMailboxLock(path, { readOnly });
  try {
    return await run();
  } finally {
    lock.release();
  }
}

// ── Folders ─────────────────────────────────────────────────────────────

const INBOX = "INBOX";
const UNREAD_FOLDERS = ["\\Drafts", "\\Trash", "\\Junk"];

function specialFolder(open: Session, use: string): string | undefined {
  return open.folders.find((folder) => folder.specialUse === use)?.path;
}

/** Folders that hold conversations, the likeliest first, capped so a search stays quick. */
function mailFolders(open: Session, skip: string[] = []): string[] {
  const order = ["\\Inbox", "\\Archive", "\\Sent"];
  const rank = (folder: ListResponse) => {
    if (folder.path.toUpperCase() === INBOX) return 0;
    const index = order.indexOf(folder.specialUse ?? "");
    return index < 0 ? order.length : index;
  };
  return open.folders
    .filter((folder) => ![...UNREAD_FOLDERS, ...skip].includes(folder.specialUse ?? ""))
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, FOLDER_LIMIT)
    .map((folder) => folder.path);
}

async function archiveFolder(open: Session): Promise<string> {
  const existing = specialFolder(open, "\\Archive");
  if (existing) return existing;
  const created = await open.client.mailboxCreate("Archive");
  if (!created) throw new Error("Couldn’t create an Archive folder in your mailbox.");
  await open.client.mailboxSubscribe(created.path).catch(() => false);
  open.folders = await open.client.list();
  return created.path;
}

// ── Finding messages ────────────────────────────────────────────────────

const OTHER_ACCOUNT = "That email is in a different account from the one DayBoard is using now.";

type MessageRef = { messageId: string } | { uidValidity: string; uid: number };

/** Where listed emails were in the inbox, for servers whose header search comes back empty. */
const inboxPlaces = new Map<string, { uidValidity: string; uid: number }>();

function bareId(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, "").replace(/^<|>$/g, "");
}

function parseRef(account: MailAccount, id: string): MessageRef {
  const match = /^imap:([0-9a-f]{12}):(?:m:(.+)|u:(\d+)\.(\d+))$/.exec(id);
  if (!match || match[1] !== mailAccountTag(account.email)) throw new Error(OTHER_ACCOUNT);
  return match[2] ? { messageId: match[2] } : { uidValidity: match[3], uid: Number(match[4]) };
}

/** The conversation's first Message-ID, the closest plain IMAP has to a thread ID. */
function threadRoot(message: FetchMessageObject): string {
  const references = parseHeaders(message.headers).get("references") ?? "";
  return (
    bareId(/<[^<>\s]+>/.exec(references)?.[0]) ||
    bareId(/<[^<>\s]+>/.exec(message.envelope?.inReplyTo ?? "")?.[0]) ||
    bareId(message.envelope?.messageId)
  );
}

function mailItem(open: Session, message: FetchMessageObject, snippet = ""): MailItem {
  const from = addressOf(message.envelope?.from);
  const prefix = `${mailAccountScope(open.account)}:`;
  const mailbox = open.client.mailbox;
  const place = { uidValidity: mailbox ? String(mailbox.uidValidity) : "", uid: message.uid };
  const messageId = bareId(message.envelope?.messageId);
  const id = messageId ? `${prefix}m:${messageId}` : `${prefix}u:${place.uidValidity}.${place.uid}`;
  if (messageId && mailbox && mailbox.path.toUpperCase() === INBOX)
    inboxPlaces.set(messageId, place);
  const root = threadRoot(message);
  return {
    id,
    threadId: root ? `${prefix}${root}` : id,
    from: from.name,
    fromEmail: from.email,
    subject: message.envelope?.subject?.trim() || "(no subject)",
    snippet,
    date: new Date(internalTime(message) || Date.now()).toISOString(),
    unread: !message.flags?.has("\\Seen"),
  };
}

/** Matching UIDs in the open folder, newest first, leaving out mail marked for deletion. */
async function search(client: ImapFlow, query: object, max?: number): Promise<number[]> {
  const uids = await client.search({ ...query, deleted: false }, { uid: true });
  if (!uids) throw new Error("Your email server couldn’t finish the search. Try again.");
  return uids.sort((a, b) => b - a).slice(0, max);
}

async function uidsByHeader(client: ImapFlow, messageId: string): Promise<number[]> {
  const candidates = await search(client, { header: { "message-id": messageId } }, 20);
  const uids: number[] = [];
  // A header search matches part of a value, so the whole ID is compared here.
  if (candidates.length)
    for await (const message of client.fetch(
      candidates.join(","),
      { uid: true, envelope: true },
      { uid: true },
    ))
      if (bareId(message.envelope?.messageId) === messageId) uids.push(message.uid);
  return uids;
}

/** The open folder's copies of the message. The same email can arrive twice. */
async function uidsInFolder(client: ImapFlow, path: string, ref: MessageRef): Promise<number[]> {
  const messageId = "messageId" in ref ? ref.messageId : "";
  if (messageId) {
    const uids = await uidsByHeader(client, messageId);
    if (uids.length) return uids;
  }
  const place = "uid" in ref ? ref : inboxPlaces.get(messageId);
  const mailbox = client.mailbox;
  if (
    !place ||
    path.toUpperCase() !== INBOX ||
    !mailbox ||
    String(mailbox.uidValidity) !== place.uidValidity
  )
    return [];
  const message = await client.fetchOne(
    String(place.uid),
    { uid: true, envelope: true, flags: true },
    { uid: true },
  );
  return message &&
    !message.flags?.has("\\Deleted") &&
    bareId(message.envelope?.messageId) === messageId
    ? [message.uid]
    : [];
}

/** Runs on the message wherever it is now, with its folder open. */
async function withMessage<T>(
  open: Session,
  id: string,
  readOnly: boolean,
  run: (uids: number[], path: string) => Promise<T>,
): Promise<T> {
  const ref = parseRef(open.account, id);
  for (const path of mailFolders(open)) {
    const found = await inFolder(open, path, readOnly, async () => {
      const uids = await uidsInFolder(open.client, path, ref);
      return uids.length ? { value: await run(uids, path) } : null;
    });
    if (found) return found.value;
  }
  throw new Error(GONE);
}

const ITEM_FIELDS = {
  uid: true,
  envelope: true,
  flags: true,
  internalDate: true,
  headers: ["references"],
};

/** Each folder's newest matches as items, newest first, one per email. */
async function findItems(
  open: Session,
  folders: string[],
  query: object,
  max: number,
  withSnippets: boolean,
): Promise<MailItem[]> {
  const items = new Map<string, MailItem>();
  for (const path of folders)
    await inFolder(open, path, true, async () => {
      const uids = await search(open.client, query, max);
      if (!uids.length) return;
      const messages: FetchMessageObject[] = [];
      for await (const message of open.client.fetch(
        uids.join(","),
        { ...ITEM_FIELDS, ...(withSnippets ? { bodyStructure: true } : {}) },
        { uid: true },
      ))
        messages.push(message);
      const previews = withSnippets ? await snippets(open.client, messages) : null;
      for (const message of messages) {
        const messageId = bareId(message.envelope?.messageId);
        // Without a Message-ID an email can only be found again by its place in the inbox.
        if (!messageId && path.toUpperCase() !== INBOX) continue;
        const item = mailItem(open, message, previews?.get(message.uid));
        const key = messageId || item.id;
        if (!items.has(key)) items.set(key, item);
      }
    });
  return [...items.values()].sort((a, b) => b.date.localeCompare(a.date)).slice(0, max);
}

// ── Reading ─────────────────────────────────────────────────────────────

export function listInbox(max: number): Promise<MailItem[]> {
  return withMailbox("read", (open) => findItems(open, [INBOX], {}, max, true));
}

export function getMessage(id: string): Promise<MailItem> {
  return withMailbox("read", (open) =>
    withMessage(open, id, true, async ([uid]) => {
      const message = await open.client.fetchOne(String(uid), ITEM_FIELDS, { uid: true });
      if (!message) throw new Error(GONE);
      return mailItem(open, message);
    }),
  );
}

/** Recent mail involving any of the given people, or mentioning the keywords when there are none. */
export async function searchRelatedMail(
  emails: string[],
  keywords: string,
  distinctThreads = false,
): Promise<MailItem[]> {
  const people = emails
    .map((email) => email.replace(/["()\s]/g, ""))
    .filter((email) => email.includes("@"));
  const terms = keywords.replace(/["()]/g, " ").trim();
  const match = people.length
    ? { or: people.flatMap((email) => [{ from: email }, { to: email }]) }
    : terms
      ? { text: terms }
      : null;
  if (!match) return [];
  const query = { ...match, since: new Date(Date.now() - 60 * DAY_MS) };
  return withMailbox("read", async (open) => {
    // Enough emails that a long conversation doesn't hide the others.
    const limit = distinctThreads ? 50 : RELATED_LIMIT;
    const items = await findItems(open, mailFolders(open), query, limit, !distinctThreads);
    if (!distinctThreads) return items;
    const threads = new Map<string, MailItem>();
    for (const item of items) if (!threads.has(item.threadId)) threads.set(item.threadId, item);
    return [...threads.values()].slice(0, RELATED_THREAD_LIMIT);
  });
}

export function getMessageBody(id: string): Promise<string> {
  return withMailbox("read", (open) =>
    withMessage(open, id, true, ([uid]) => messageBody(open.client, uid)),
  );
}

async function replyContext(open: Session, uid: number): Promise<ReplyContext> {
  const message = await open.client.fetchOne(String(uid), ITEM_FIELDS, { uid: true });
  if (!message) throw new Error(GONE);
  const envelope = message.envelope;
  const messageId = bareId(envelope?.messageId);
  const references = parseHeaders(message.headers).get("references") ?? "";
  return {
    to: formatAddress(addressOf(envelope?.replyTo?.length ? envelope.replyTo : envelope?.from)),
    subject: envelope?.subject ?? "",
    messageId: messageId && `<${messageId}>`,
    references: [references, messageId && `<${messageId}>`].filter(Boolean).join(" "),
    threadId: mailItem(open, message).threadId,
  };
}

/** The headers a reply to `id` needs to thread in the recipient's client. */
export function getReplyContext(id: string): Promise<ReplyContext> {
  return withMailbox("read", (open) =>
    withMessage(open, id, true, ([uid]) => replyContext(open, uid)),
  );
}

/** The last 90 days of received mail with its list headers, for the subscriptions manager. */
export function listSubscriptionMessages(max = 300): Promise<SubscriptionMessage[]> {
  return withMailbox("read", async (open) => {
    const result: SubscriptionMessage[] = [];
    for (const path of mailFolders(open, ["\\Sent"]))
      await inFolder(open, path, true, async () => {
        const since = new Date(Date.now() - 90 * DAY_MS);
        const uids = await search(open.client, { since }, max);
        if (!uids.length) return;
        for await (const message of open.client.fetch(
          uids.join(","),
          {
            uid: true,
            envelope: true,
            flags: true,
            internalDate: true,
            headers: ["list-unsubscribe", "list-unsubscribe-post"],
          },
          { uid: true },
        )) {
          const from = addressOf(message.envelope?.from);
          const headers = parseHeaders(message.headers);
          result.push({
            from: from.name,
            fromEmail: from.email,
            listUnsubscribe: headers.get("list-unsubscribe") ?? "",
            listUnsubscribePost: headers.get("list-unsubscribe-post") ?? "",
            unread: !message.flags?.has("\\Seen"),
            date: internalTime(message),
          });
        }
      });
    return result.sort((a, b) => b.date - a.date).slice(0, max);
  });
}

/** True when someone other than this account wrote in the conversation after `after` (ms). */
export function threadHasReplyAfter(threadId: string, after: number): Promise<boolean> {
  return withMailbox("read", async (open) => {
    const prefix = `${mailAccountScope(open.account)}:`;
    // Answering "no reply" here would remind the user about a conversation nobody checked.
    if (!threadId.startsWith(prefix)) throw new Error(OTHER_ACCOUNT);
    const root = threadId.slice(prefix.length);
    const me = open.account.email.toLowerCase();
    // SINCE compares whole days in the server's time zone, so start a day early.
    const query = {
      since: new Date(after - DAY_MS),
      or: [{ header: { references: root } }, { header: { "in-reply-to": root } }],
    };
    for (const path of mailFolders(open, ["\\Sent"])) {
      const replied = await inFolder(open, path, true, async () => {
        const uids = await search(open.client, query, 200);
        if (!uids.length) return false;
        for await (const message of open.client.fetch(
          uids.join(","),
          { uid: true, envelope: true, internalDate: true },
          { uid: true },
        ))
          if (
            internalTime(message) > after &&
            addressOf(message.envelope?.from).email.toLowerCase() !== me
          )
            return true;
        return false;
      });
      if (replied) return true;
    }
    return false;
  });
}

// ── Changing ────────────────────────────────────────────────────────────

async function setSeen(client: ImapFlow, uid: string, seen: boolean): Promise<void> {
  const done = seen
    ? await client.messageFlagsAdd(uid, ["\\Seen"], { uid: true })
    : await client.messageFlagsRemove(uid, ["\\Seen"], { uid: true });
  if (!done) throw new Error("Your email server didn’t save that change. Try again.");
}

async function moveMessage(client: ImapFlow, uid: string, destination: string): Promise<void> {
  const options = { uid: true };
  const canRemoveOne = ["MOVE", "UIDPLUS"].some((name) => client.capabilities.has(name));
  // Without either extension, expunging would also erase whatever else is marked for deletion,
  // so the original is only marked and DayBoard stops listing it.
  const moved = canRemoveOne
    ? await client.messageMove(uid, destination, options)
    : (await client.messageCopy(uid, destination, options)) &&
      (await client.messageFlagsAdd(uid, ["\\Deleted"], options));
  if (!moved) throw new Error("Your email server didn’t move that email. Try again.");
}

/**
 * Whether the email can still be found once it leaves the inbox. That takes a Message-ID and a
 * server that searches headers, and without both a snoozed email would never come back.
 */
export function canFindLater(id: string): Promise<boolean> {
  return withMailbox("read", async (open) => {
    const ref = parseRef(open.account, id);
    if (!("messageId" in ref)) return false;
    for (const path of mailFolders(open))
      if (
        await inFolder(
          open,
          path,
          true,
          async () => (await uidsByHeader(open.client, ref.messageId)).length > 0,
        )
      )
        return true;
    return false;
  });
}

/** Applies the two Gmail label changes DayBoard uses: INBOX is the folder, UNREAD the flag. */
export async function modifyMessage(
  id: string,
  removeLabelIds: string[],
  addLabelIds: string[] = [],
): Promise<void> {
  for (const label of [...removeLabelIds, ...addLabelIds])
    if (label !== "INBOX" && label !== "UNREAD")
      throw new Error(`Mail label ${label} isn't supported`);
  return withMailbox("write", async (open) => {
    const archive = removeLabelIds.includes("INBOX") ? await archiveFolder(open) : null;
    await withMessage(open, id, false, async (uids, path) => {
      const range = uids.join(",");
      const inInbox = path.toUpperCase() === INBOX;
      if (addLabelIds.includes("UNREAD")) await setSeen(open.client, range, false);
      if (removeLabelIds.includes("UNREAD")) await setSeen(open.client, range, true);
      if (archive && inInbox) await moveMessage(open.client, range, archive);
      if (addLabelIds.includes("INBOX") && !inInbox) await moveMessage(open.client, range, INBOX);
    });
  });
}

export function createReplyDraft(id: string, body: string): Promise<{ draftId: string }> {
  // A lost connection after the draft is saved must not save it twice, so this never retries.
  return withMailbox("write", async (open) => {
    const drafts = specialFolder(open, "\\Drafts");
    if (!drafts) throw new Error("Couldn’t find a Drafts folder in your mailbox.");
    const context = await withMessage(open, id, true, ([uid]) => replyContext(open, uid));
    const from = open.account.email;
    const messageId = newMessageId(from);
    const message = buildMessage(
      {
        to: [context.to],
        subject: replySubject(context.subject),
        body,
        inReplyTo: context.messageId || undefined,
        references: context.references || undefined,
      },
      { from, date: new Date(), messageId },
    );
    if (!(await open.client.append(drafts, message, ["\\Draft", "\\Seen"])))
      throw new Error("Your email server didn’t save the draft. Try again.");
    return { draftId: messageId };
  });
}

/** Files a sent email in Sent, unless the provider already did. */
async function fileInSent(raw: string, messageId: string): Promise<void> {
  await withMailbox("write", async (open) => {
    const sent = specialFolder(open, "\\Sent");
    if (!sent) throw new Error("No Sent folder");
    const ref = { messageId: bareId(messageId) };
    const filed = await inFolder(open, sent, true, () => uidsInFolder(open.client, sent, ref));
    if (!filed.length && !(await open.client.append(sent, raw, ["\\Seen"])))
      throw new Error("The server refused the copy");
  });
}

/** Sends the email and returns the addresses the server refused, when it accepted others. */
export async function sendMail(message: ComposedMessage): Promise<string[]> {
  const account = await activeAccount();
  const messageId = newMessageId(account.email);
  const raw = buildMessage(message, { from: account.email, date: new Date(), messageId });
  const transport = newTransport(account.smtp, account.password);
  let refused: string[];
  try {
    const info = await transport.sendMail({
      envelope: {
        from: account.email,
        to: [...message.to, ...(message.cc ?? [])].map(recipientAddress),
      },
      raw,
    });
    refused = info.rejected;
  } catch (error) {
    if (isPasswordRefusal(error)) {
      rejected = account;
      throw rejectedError(account);
    }
    throw error;
  } finally {
    transport.close();
  }
  // The email is out. A failed copy must not look like a failed send, or it would go twice.
  await fileInSent(raw, messageId).catch((error: unknown) =>
    logger.warn("mail", "Could not file the sent email in Sent", error),
  );
  return refused;
}

// ── Connecting ──────────────────────────────────────────────────────────

export interface MailAccountInput {
  provider: MailProviderId;
  email: string;
  password: string;
  /** Empty when it is the email address. */
  username: string;
  imap: MailServer;
  smtp: MailServer;
}

async function checkImap(server: MailAccountServer, password: string): Promise<boolean> {
  const client = newClient(server, password);
  try {
    await client.connect();
    await client.logout().catch(() => {});
    return true;
  } catch (error) {
    if (isPasswordRefusal(error)) return false;
    throw connectionError(error, server);
  } finally {
    client.close();
  }
}

/** Signs in to both servers without saving anything, and returns the account ready to save. */
export async function verifyMailAccount(input: MailAccountInput): Promise<MailAccount> {
  const { provider, email, password } = input;
  const unsupported = unsupportedMail(email, [input.imap.host, input.smtp.host]);
  if (unsupported) throw new Error(unsupported);
  const refused = async () =>
    new Error(
      (await usesMicrosoft(email))
        ? MICROSOFT_UNSUPPORTED
        : `The server didn’t accept that password for ${email}. ${MAIL_PROVIDERS.find((item) => item.id === provider)?.help ?? ""}`.trim(),
    );
  const user = input.username || email;
  // Apple's IMAP server usually wants only the part before the @.
  const users = provider === "icloud" && !input.username ? [email.split("@")[0], email] : [user];
  let imap: MailAccountServer | null = null;
  for (const candidate of users) {
    const server = { ...input.imap, user: candidate };
    if (await checkImap(server, password)) {
      imap = server;
      break;
    }
  }
  if (!imap) throw await refused();
  const smtp = { ...input.smtp, user };
  const transport = newTransport(smtp, password);
  try {
    await transport.verify();
  } catch (error) {
    if (isPasswordRefusal(error))
      throw new Error(
        `DayBoard can read ${email}, but ${smtp.host} didn’t accept the password for sending. Check the outgoing server.`,
        { cause: error },
      );
    throw connectionError(error, smtp);
  } finally {
    transport.close();
  }
  return { provider, email, password, imap, smtp };
}

export async function connectMailAccount(account: MailAccount): Promise<void> {
  dropSession();
  inboxPlaces.clear();
  await saveMailAccount(account);
  rejected = null;
}

export async function disconnectMailAccount(): Promise<void> {
  dropSession();
  inboxPlaces.clear();
  rejected = null;
  await clearMailAccount();
}
