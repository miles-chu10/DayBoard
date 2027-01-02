// The one mailbox DayBoard shows: the connected email account when there is one, else Gmail.

import * as gmail from "./gmail-imap.js";
import * as imap from "./imap-mail.js";
import type { ComposedMessage } from "./mail-compose.js";
import { mailAccountScope, readMailAccount } from "./mail-account.js";

type MailBackend = Pick<
  typeof gmail,
  | "listInbox"
  | "getMessage"
  | "searchRelatedMail"
  | "getMessageBody"
  | "getReplyContext"
  | "listSubscriptionMessages"
  | "threadHasReplyAfter"
  | "modifyMessage"
  | "createReplyDraft"
>;

async function backend(): Promise<MailBackend> {
  return (await readMailAccount()) ? imap : gmail;
}

/** The scope drafts, snoozes and follow-ups belong to, or null while mail comes from Gmail. */
export async function otherMailScope(): Promise<string | null> {
  const account = await readMailAccount();
  return account ? mailAccountScope(account) : null;
}

export const listInbox: MailBackend["listInbox"] = async (...args) =>
  (await backend()).listInbox(...args);
export const getMessage: MailBackend["getMessage"] = async (...args) =>
  (await backend()).getMessage(...args);
export const searchRelatedMail: MailBackend["searchRelatedMail"] = async (...args) =>
  (await backend()).searchRelatedMail(...args);
export const getMessageBody: MailBackend["getMessageBody"] = async (...args) =>
  (await backend()).getMessageBody(...args);
export const getReplyContext: MailBackend["getReplyContext"] = async (...args) =>
  (await backend()).getReplyContext(...args);
export const listSubscriptionMessages: MailBackend["listSubscriptionMessages"] = async (...args) =>
  (await backend()).listSubscriptionMessages(...args);
export const threadHasReplyAfter: MailBackend["threadHasReplyAfter"] = async (...args) =>
  (await backend()).threadHasReplyAfter(...args);
export const modifyMessage: MailBackend["modifyMessage"] = async (...args) =>
  (await backend()).modifyMessage(...args);
export const createReplyDraft: MailBackend["createReplyDraft"] = async (...args) =>
  (await backend()).createReplyDraft(...args);
/** Whether a snoozed email could be found again. Gmail finds any email by its ID. */
export const canFindLater = async (id: string): Promise<boolean> =>
  (await readMailAccount()) ? imap.canFindLater(id) : true;

/** Sends the email and returns the addresses the server refused, when it accepted others. */
export async function sendMail(message: ComposedMessage): Promise<string[]> {
  if (await readMailAccount()) return imap.sendMail(message);
  await gmail.sendMail(message);
  return [];
}
