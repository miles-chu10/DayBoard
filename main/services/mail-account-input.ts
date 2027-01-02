import { mailProvider, type MailServer } from "../../shared/mail-providers.js";
import type { MailAccountInput } from "./imap-mail.js";

const EMAIL_RE = /^[^\s@<>"(),:;]+@[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?$/i;
const HOST_RE = /^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/i;

function text(input: Record<string, unknown>, key: string, max: number): string {
  const value = input[key] ?? "";
  if (typeof value !== "string" || value.length > max)
    throw new Error(`mailAccount:connect: "${key}" isn't valid`);
  return value;
}

function server(value: unknown, label: string): MailServer {
  const { host, port } = (value ?? {}) as Partial<Record<"host" | "port", unknown>>;
  const name = typeof host === "string" ? host.trim().toLowerCase() : "";
  if (!HOST_RE.test(name)) throw new Error(`Enter the ${label} server, like mail.example.com.`);
  if (typeof port !== "number" || !Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error(`The ${label} port must be a number from 1 to 65535.`);
  return { host: name, port };
}

/** Checks what the connect form sent, with messages a person can act on. */
export function parseMailAccountInput(input: Record<string, unknown>): MailAccountInput {
  const provider = mailProvider(text(input, "provider", 20));
  if (!provider) throw new Error('mailAccount:connect: "provider" isn\'t valid');
  const email = text(input, "email", 320).trim();
  if (!EMAIL_RE.test(email)) throw new Error("Enter your full email address.");
  // Providers show app passwords in groups; the spaces are only for reading.
  const typed = text(input, "password", 500);
  const password =
    provider.id === "yahoo" || provider.id === "fastmail" ? typed.replace(/\s+/g, "") : typed;
  if (!password.trim()) throw new Error("Enter the password.");
  return {
    provider: provider.id,
    email,
    password,
    username: text(input, "username", 320).trim(),
    imap: server(input.imap, "incoming (IMAP)"),
    smtp: server(input.smtp, "outgoing (SMTP)"),
  };
}
