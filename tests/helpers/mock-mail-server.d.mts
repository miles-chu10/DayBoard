export interface MailCertificate {
  certFile: string;
  remove(): void;
}

export interface MockMessage {
  raw: string;
  date: Date;
}

export interface MockMail {
  imap: { port: number };
  smtp: { port: number };
  state: {
    refuseLogin: string;
    holdLogin: Promise<void> | null;
    unknown: Set<string>;
    commands: string[];
    logins: unknown[];
    sent: { raw: string; to: string[] }[];
  };
  add(mailbox: string, message: MockMessage): unknown;
  drop(): void;
  close(): Promise<unknown>;
}

export function makeCertificate(): MailCertificate;
export function startMockMail(options: { certificate: MailCertificate }): Promise<MockMail>;
export function mail(options: {
  id: string;
  from: string;
  subject: string;
  body: string;
}): MockMessage;
