/** Email providers DayBoard can read and send from with an app password or mailbox password. */

export type MailProviderId = "ionos" | "godaddy" | "icloud" | "yahoo" | "fastmail" | "other";

export interface MailServer {
  host: string;
  port: number;
}

export interface MailProvider {
  id: MailProviderId;
  name: string;
  /** Null when the user has to type the servers. */
  imap: MailServer | null;
  smtp: MailServer | null;
  passwordLabel: string;
  /** Which password to use and where to get it. */
  help: string;
  helpUrl?: string;
  /** Addresses that are always with this provider. */
  domains: string[];
}

export const MAIL_PROVIDERS: readonly MailProvider[] = [
  {
    id: "ionos",
    name: "IONOS",
    imap: { host: "imap.ionos.com", port: 993 },
    smtp: { host: "smtp.ionos.com", port: 465 },
    passwordLabel: "Mailbox password",
    help: "Use the password for this mailbox, not your IONOS account password. With 2-step verification on, create an app password in IONOS Webmail first. Outside the US, IONOS may list its servers under your country, such as imap.ionos.co.uk or imap.ionos.de.",
    helpUrl:
      "https://www.ionos.com/help/email/general-topics/ionos-mail-server-details-for-imap-pop3-and-smtp/",
    domains: [],
  },
  {
    id: "godaddy",
    name: "GoDaddy Professional Email",
    imap: { host: "imap.secureserver.net", port: 993 },
    smtp: { host: "smtpout.secureserver.net", port: 465 },
    passwordLabel: "Email password",
    help: "Use the password for this email address, not your GoDaddy account password. Email you bought from GoDaddy as Microsoft 365 can’t connect yet.",
    helpUrl:
      "https://www.godaddy.com/help/use-imap-settings-to-add-my-professional-email-to-a-client-32204",
    domains: [],
  },
  {
    id: "icloud",
    name: "iCloud Mail",
    imap: { host: "imap.mail.me.com", port: 993 },
    smtp: { host: "smtp.mail.me.com", port: 587 },
    passwordLabel: "App-specific password",
    help: "Apple needs an app-specific password. Create one at account.apple.com under Sign-In and Security.",
    helpUrl: "https://support.apple.com/en-us/102654",
    domains: ["icloud.com", "me.com", "mac.com"],
  },
  {
    id: "yahoo",
    name: "Yahoo Mail",
    imap: { host: "imap.mail.yahoo.com", port: 993 },
    smtp: { host: "smtp.mail.yahoo.com", port: 465 },
    passwordLabel: "App password",
    help: "Yahoo needs an app password. Create one in your Yahoo account’s Security settings.",
    helpUrl: "https://help.yahoo.com/kb/SLN15241.html",
    domains: ["yahoo.com", "ymail.com", "rocketmail.com"],
  },
  {
    id: "fastmail",
    name: "Fastmail",
    imap: { host: "imap.fastmail.com", port: 993 },
    smtp: { host: "smtp.fastmail.com", port: 465 },
    passwordLabel: "App password",
    help: "Fastmail needs an app password with mail access. Create one in Settings under Privacy & Security. Fastmail’s Basic plan doesn’t include this.",
    helpUrl: "https://www.fastmail.help/hc/en-us/articles/360058752854",
    domains: ["fastmail.com", "fastmail.fm"],
  },
  {
    id: "other",
    name: "Other (IMAP)",
    imap: null,
    smtp: null,
    passwordLabel: "Password",
    help: "Your email provider’s help pages list its IMAP and SMTP servers. If you use 2-step verification, you probably need an app password.",
    domains: [],
  },
];

export const MICROSOFT_UNSUPPORTED =
  "DayBoard can’t connect Outlook, Hotmail or Microsoft 365 email yet. Microsoft no longer lets apps sign in with a password.";

export const USE_GMAIL_INSTEAD = "For a Gmail address, sign in with Google and use Connect Gmail.";

const MICROSOFT_DOMAIN = /^(outlook|hotmail|live|msn)\.[a-z]{2,3}(\.[a-z]{2})?$/;
const MICROSOFT_HOST = /(^|\.)(office365\.com|outlook\.com|hotmail\.com|live\.com)$/;
const GMAIL_HOST = /(^|\.)(gmail\.com|googlemail\.com)$/;

export function mailDomain(email: string): string {
  return email
    .slice(email.lastIndexOf("@") + 1)
    .trim()
    .toLowerCase();
}

export function mailProvider(id: string): MailProvider | undefined {
  return MAIL_PROVIDERS.find((provider) => provider.id === id);
}

export function providerForEmail(email: string): MailProvider | undefined {
  const domain = mailDomain(email);
  return MAIL_PROVIDERS.find((provider) => provider.domains.includes(domain));
}

/** Why this address or server can't connect with a password, or null when it may. */
export function unsupportedMail(email: string, hosts: readonly string[] = []): string | null {
  const domain = mailDomain(email);
  const servers = hosts.map((host) => host.trim().toLowerCase());
  if (MICROSOFT_DOMAIN.test(domain) || servers.some((host) => MICROSOFT_HOST.test(host)))
    return MICROSOFT_UNSUPPORTED;
  if (GMAIL_HOST.test(domain) || servers.some((host) => GMAIL_HOST.test(host)))
    return USE_GMAIL_INSTEAD;
  return null;
}
