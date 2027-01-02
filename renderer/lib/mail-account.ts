import type { AccountsStatus, MailItem } from "@main/shared-types";

/** The address DayBoard's mail comes from: the other email account when there is one, else Gmail's. */
export function mailAddress(accounts: AccountsStatus | undefined): string | null {
  return accounts?.otherMail?.email ?? accounts?.google.email ?? null;
}

/** Whether mail comes from an account other than Gmail, working or not. */
export function usesOtherMail(accounts: AccountsStatus | undefined): boolean {
  return Boolean(accounts?.otherMail?.email);
}

/** Every address that is the user's own, in lower case. */
export function ownAddresses(accounts: AccountsStatus | undefined): string[] {
  return [accounts?.google.email, accounts?.otherMail?.email].flatMap((email) =>
    email ? [email.toLowerCase()] : [],
  );
}

/** What an email is sent under. The backend refuses it once mail comes from somewhere else. */
export function mailScope(
  accounts: AccountsStatus | undefined,
  agendaScope: string | undefined,
): string | undefined {
  return accounts?.otherMail?.scope ?? agendaScope;
}

/** The email in Gmail on the web, or null for one that isn't in Gmail. */
export function gmailMessageUrl(
  message: Pick<MailItem, "threadId">,
  googleEmail: string | null | undefined,
): string | null {
  if (message.threadId.startsWith("imap:")) return null;
  const user = googleEmail ? `?authuser=${encodeURIComponent(googleEmail)}` : "";
  return `https://mail.google.com/mail/${user}#all/${message.threadId}`;
}

/** Notes for a task made from an email, with a link back when there is one. */
export function emailTaskNotes(
  message: Pick<MailItem, "subject" | "threadId">,
  googleEmail: string | null | undefined,
): string {
  return [`From email: ${message.subject}`, gmailMessageUrl(message, googleEmail)]
    .filter(Boolean)
    .join("\n");
}
