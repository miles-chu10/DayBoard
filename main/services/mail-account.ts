// The email account DayBoard uses instead of Gmail, stored encrypted like other credentials.
// Mail comes from one account at a time: while this one is saved, Gmail waits.

import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";

import { app, safeStorage } from "../platform/index.js";
import type { MailProviderId, MailServer } from "../../shared/mail-providers.js";

import { createSerialQueue, readFileIfExists, writeFileAtomic } from "./file-store.js";

export interface MailAccountServer extends MailServer {
  user: string;
}

export interface MailAccount {
  provider: MailProviderId;
  email: string;
  password: string;
  imap: MailAccountServer;
  smtp: MailAccountServer;
}

const queue = createSerialQueue();
let cached: MailAccount | null | undefined;

function accountPath(): string {
  return path.join(app.getPath("userData"), "mail-account.bin");
}

function isServer(value: unknown): value is MailAccountServer {
  const server = value as Partial<MailAccountServer> | null | undefined;
  return (
    typeof server?.host === "string" &&
    typeof server.port === "number" &&
    typeof server.user === "string"
  );
}

function isAccount(value: unknown): value is MailAccount {
  const account = value as Partial<MailAccount> | null | undefined;
  return (
    typeof account?.provider === "string" &&
    typeof account.email === "string" &&
    typeof account.password === "string" &&
    isServer(account.imap) &&
    isServer(account.smtp)
  );
}

/** Identifies an address in message IDs and saved schedules without storing it there. */
export function mailAccountTag(email: string): string {
  return createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 12);
}

/** Keys drafts, held emails, snoozes and follow-ups to this account. */
export function mailAccountScope(account: Pick<MailAccount, "email">): string {
  return `imap:${mailAccountTag(account.email)}`;
}

/**
 * Throws when an account is saved but can't be read. Answering "none" would hand its mail to
 * Gmail, and a Keychain that opens in the middle of a send would hand the rest back.
 */
export function readMailAccount(): Promise<MailAccount | null> {
  return queue(async () => {
    if (cached !== undefined) return cached;
    const stored = await readFileIfExists(accountPath());
    if (!stored) return (cached = null);
    try {
      const parsed: unknown = JSON.parse(await safeStorage.decryptString(stored));
      if (!isAccount(parsed)) throw new Error("The saved email account is incomplete");
      return (cached = parsed);
    } catch (error) {
      // Not remembered, so a passing failure can clear. After a failed Keychain read, Electron
      // doesn't ask the Keychain again until DayBoard restarts.
      throw new Error(
        "DayBoard couldn't read your saved email account. Quit and reopen DayBoard. If that doesn't help, connect the account again in Settings → Sources.",
        { cause: error },
      );
    }
  });
}

export function saveMailAccount(account: MailAccount): Promise<void> {
  return queue(async () => {
    await writeFileAtomic(accountPath(), await safeStorage.encryptString(JSON.stringify(account)));
    cached = account;
  });
}

export function clearMailAccount(): Promise<void> {
  return queue(async () => {
    await fs.rm(accountPath(), { force: true });
    cached = null;
  });
}
