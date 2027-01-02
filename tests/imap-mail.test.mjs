import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { after, before, beforeEach, test } from "node:test";
import * as tls from "node:tls";
import { fileURLToPath } from "node:url";

import { build } from "esbuild";

import { mail, makeCertificate, startMockMail } from "./helpers/mock-mail-server.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));
const profile = await mkdtemp(path.join(tmpdir(), "dayboard-imap-mail-"));
const accountFile = path.join(profile, "mail-account.bin");
const fixture = (globalThis.__imapMailFixture = {
  profile,
  google: { connected: false, email: null },
  mx: [],
  warnings: [],
});

const stubs = {
  "dayboard:platform": `
    const fixture = globalThis.__imapMailFixture;
    export const app = { getPath: () => fixture.profile };
    export const logger = { warn: (...args) => fixture.warnings.push(args), error() {}, info() {} };
    // Reversed text stands in for the Keychain, so a test can tell the file isn't plain.
    export const safeStorage = {
      encryptString: async (text) => Buffer.from([...text].reverse().join("")),
      decryptString: async (bytes) => {
        if (fixture.locked) throw new Error("The Keychain is locked");
        return [...bytes.toString()].reverse().join("");
      },
    };`,
  "./google-auth.js": `
    export class GoogleAuthError extends Error {
      constructor(reason, message) { super(message); this.reason = reason; }
    }
    export const getGoogleStatus = async () => globalThis.__imapMailFixture.google;`,
  "node:dns/promises": `export const resolveMx = async () => {
    const { mx } = globalThis.__imapMailFixture;
    if (!mx.length) throw new Error("ENOTFOUND");
    return mx.map((exchange) => ({ exchange, priority: 0 }));
  };`,
};

let sequence = 0;
/** A fresh copy of the mail code over the same profile, as after reopening DayBoard. */
async function openDayBoard() {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: root,
      loader: "ts",
      contents: `
        export * as imap from "./main/services/imap-mail.ts";
        export * as service from "./main/services/mail-service.ts";
        export * as gmailAccount from "./main/services/gmail-account.ts";
        export * as gmail from "./main/services/gmail-imap.ts";`,
    },
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
    plugins: [
      {
        name: "imap-mail-fixtures",
        setup(api) {
          api.onResolve({ filter: /.*/ }, ({ path: name }) => {
            const key = name.endsWith("platform/index.js") ? "dayboard:platform" : name;
            if (key in stubs) return { path: key, namespace: "stub" };
            if (name === "imapflow" || name === "nodemailer")
              return { path: import.meta.resolve(name), external: true };
          });
          api.onLoad({ filter: /.*/, namespace: "stub" }, ({ path: key }) => ({
            contents: stubs[key],
          }));
        },
      },
    ],
  });
  const source = `${outputFiles[0].text}\n// ${sequence++}`;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

const HOUR = 3_600_000;
const ago = (hours) => new Date(Date.now() - hours * HOUR);
let certificate;
let stranger;
let app;
let server;

before(() => {
  certificate = makeCertificate();
  stranger = makeCertificate();
  tls.setDefaultCACertificates([...tls.getCACertificates("default"), certificate.cert]);
});
after(async () => {
  certificate.remove();
  stranger.remove();
  await rm(profile, { recursive: true, force: true });
});
beforeEach(async () => {
  await rm(accountFile, { force: true });
  await rm(path.join(profile, "gmail-app-password.bin"), { force: true });
  Object.assign(fixture, { google: { connected: false, email: null }, mx: [], warnings: [] });
  app = await openDayBoard();
});

async function start(t, options = {}) {
  server = await startMockMail({ certificate, ...options });
  const own = server;
  const opened = app;
  t.after(async () => {
    await opened.imap.disconnectMailAccount().catch(() => {});
    await own.close();
  });
  return own;
}
const input = (overrides = {}) => ({
  provider: "other",
  email: "me@example.test",
  password: "correct-password",
  username: "",
  imap: server.imap,
  smtp: server.smtp,
  ...overrides,
});
const connect = async (overrides) =>
  app.imap.connectMailAccount(await app.imap.verifyMailAccount(input(overrides)));

test("connecting checks both servers, then lists the inbox newest first", async (t) => {
  await start(t);
  server.add(
    "INBOX",
    mail({ id: "a@x", from: "Ana <ana@x.test>", subject: "Older", body: "One", date: ago(3) }),
    ["\\Seen"],
  );
  server.add(
    "INBOX",
    mail({ id: "b@x", from: "ben@x.test", subject: "Newer", body: "Two\r\nlines", date: ago(1) }),
  );
  server.add("INBOX", mail({ id: "c@x", from: "cy@x.test", subject: "Gone" }), ["\\Deleted"]);
  await connect();
  assert.deepEqual(
    server.state.logins.map((login) => login.protocol),
    ["imap", "smtp"],
  );
  const inbox = await app.service.listInbox(10);
  assert.deepEqual(
    inbox.map(({ from, fromEmail, subject, snippet, unread }) => ({
      from,
      fromEmail,
      subject,
      snippet,
      unread,
    })),
    [
      {
        from: "ben@x.test",
        fromEmail: "ben@x.test",
        subject: "Newer",
        snippet: "Two lines",
        unread: true,
      },
      { from: "Ana", fromEmail: "ana@x.test", subject: "Older", snippet: "One", unread: false },
    ],
  );
  assert.equal(await app.service.getMessageBody(inbox[1].id), "One");
  const { scope, ...status } = await app.imap.getMailAccountStatus();
  assert.deepEqual(status, {
    connected: true,
    email: "me@example.test",
    rejected: false,
    provider: "other",
    imap: server.imap,
    smtp: server.smtp,
  });
  assert.match(scope, /^imap:[0-9a-f]{12}$/);
});

test("a wrong password is refused and nothing is saved", async (t) => {
  await start(t);
  await assert.rejects(connect({ password: "wrong" }), /didn’t accept that password/);
  assert.equal((await app.imap.getMailAccountStatus()).email, null);
  await assert.rejects(readFile(accountFile), /ENOENT/);
});

test("a refused password on a Microsoft 365 domain says why", async (t) => {
  await start(t);
  fixture.mx = ["example-test.mail.protection.outlook.com"];
  await assert.rejects(connect({ password: "wrong" }), /Microsoft 365 email yet/);
});

test("Microsoft and Gmail addresses are turned away before any sign-in", async (t) => {
  await start(t);
  await assert.rejects(connect({ email: "me@outlook.com" }), /can’t connect Outlook/);
  await assert.rejects(connect({ email: "me@hotmail.co.uk" }), /can’t connect Outlook/);
  await assert.rejects(
    connect({ imap: { host: "outlook.office365.com", port: 993 } }),
    /can’t connect Outlook/,
  );
  await assert.rejects(connect({ email: "me@gmail.com" }), /Connect Gmail/);
  assert.equal(server.state.logins.length, 0);
});

test("the password is never sent to a server with an untrusted certificate", async (t) => {
  await start(t, { certificate: stranger });
  await assert.rejects(connect(), /didn’t prove its identity/);
  assert.equal(server.state.logins.length, 0);
});

test("STARTTLS ports encrypt before signing in, and refuse a server that can't", async (t) => {
  await start(t, { imapStartTlsPort: 1143, smtpStartTlsPort: 2525 });
  await connect();
  assert.equal(server.state.logins.length, 2);
  assert.deepEqual(server.state.exposed, []);
  await app.imap.disconnectMailAccount();
  await server.close();

  await start(t, { imapStartTlsPort: 1143, smtpStartTlsPort: 2525, offerStartTls: false });
  await assert.rejects(connect(), /Couldn’t connect securely/);
  assert.equal(server.state.logins.length, 0);
});

test("an unreachable server is a connection problem, not a password problem", async (t) => {
  await start(t);
  const closed = server.imap;
  await server.close();
  await assert.rejects(connect({ imap: closed }), /Couldn’t connect securely to localhost/);
});

test("a password the sending server refuses isn't saved", async (t) => {
  await start(t);
  server.state.smtpPassword = "another";
  await assert.rejects(connect(), /didn’t accept the password for sending/);
  assert.equal((await app.imap.getMailAccountStatus()).email, null);
});

test("iCloud signs in with the name alone, then with the full address", async (t) => {
  await start(t, { user: "me@icloud.com", imapUser: "me" });
  await connect({ provider: "icloud", email: "me@icloud.com" });
  assert.deepEqual(server.state.logins, [
    { protocol: "imap", user: "me" },
    { protocol: "smtp", user: "me@icloud.com" },
  ]);
  server.state.imapUser = "me@icloud.com";
  server.state.logins.length = 0;
  await connect({ provider: "icloud", email: "me@icloud.com" });
  assert.deepEqual(
    server.state.logins.map((login) => login.user),
    ["me", "me@icloud.com", "me@icloud.com"],
  );
});

test("the account survives reopening and its password isn't stored in plain text", async (t) => {
  await start(t);
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Hello" }));
  await connect();
  const [before] = await app.service.listInbox(5);
  assert.ok(!(await readFile(accountFile, "utf8")).includes("correct-password"));
  const reopened = await openDayBoard();
  t.after(() => reopened.imap.disconnectMailAccount());
  const [after_] = await reopened.service.listInbox(5);
  assert.equal(after_.id, before.id);
  assert.equal(await reopened.service.otherMailScope(), await app.service.otherMailScope());
});

test("a password the server stops accepting asks to connect again, a busy server doesn't", async (t) => {
  await start(t);
  await connect();
  server.state.refuseLogin = "[UNAVAILABLE] Try later";
  await assert.rejects(app.service.listInbox(5), /Couldn’t reach your email server/);
  assert.equal((await app.imap.getMailAccountStatus()).connected, true);

  server.state.refuseLogin = "[AUTHENTICATIONFAILED] No";
  await assert.rejects(app.service.listInbox(5), { reason: "mail-not-connected" });
  const status = await app.imap.getMailAccountStatus();
  assert.deepEqual(
    [status.connected, status.rejected, status.email],
    [false, true, "me@example.test"],
  );
  // It stops trying, so the server doesn't lock the account.
  const logins = server.state.logins.length;
  await assert.rejects(app.service.listInbox(5), { reason: "mail-not-connected" });
  assert.equal(server.state.logins.length, logins);

  server.state.refuseLogin = "";
  await connect();
  assert.equal((await app.imap.getMailAccountStatus()).connected, true);
});

test("reading again after a dropped connection reconnects", async (t) => {
  await start(t);
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Hello" }));
  await connect();
  await app.service.listInbox(5);
  server.drop();
  assert.equal((await app.service.listInbox(5)).length, 1);
});

test("archiving creates an Archive folder, and a snoozed email comes back with the same ID", async (t) => {
  await start(t);
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Keep" }));
  server.add("INBOX", mail({ id: "b@x", from: "ana@x.test", subject: "Move" }));
  await connect();
  const item = (await app.service.listInbox(5)).find((message) => message.subject === "Move");
  await app.service.modifyMessage(item.id, ["INBOX"]);
  assert.deepEqual(server.subjects("INBOX"), ["Keep"]);
  assert.deepEqual(server.subjects("Archive"), ["Move"]);
  assert.equal(await app.service.getMessageBody(item.id), "");

  await app.service.modifyMessage(item.id, ["UNREAD"]);
  assert.equal((await app.service.getMessage(item.id)).unread, false);
  await app.service.modifyMessage(item.id, [], ["INBOX", "UNREAD"]);
  assert.deepEqual(server.subjects("Archive"), []);
  const back = (await app.service.listInbox(5)).find((message) => message.subject === "Move");
  assert.equal(back.id, item.id);
  assert.equal(back.unread, true);
});

test("without MOVE or UIDPLUS, archiving never erases other mail marked for deletion", async (t) => {
  await start(t, { capabilities: [] });
  server.add("INBOX", mail({ id: "old@x", from: "ana@x.test", subject: "Marked elsewhere" }), [
    "\\Deleted",
  ]);
  server.add("INBOX", mail({ id: "b@x", from: "ana@x.test", subject: "Move" }));
  await connect();
  const [item] = await app.service.listInbox(5);
  await app.service.modifyMessage(item.id, ["INBOX"]);
  assert.deepEqual(await app.service.listInbox(5), []);
  assert.deepEqual(server.subjects("Archive"), ["Move"]);
  assert.equal(server.state.folders.get("INBOX").messages.length, 2);
  assert.ok(!server.state.commands.some((command) => command.endsWith("EXPUNGE")));
  await app.service.modifyMessage(item.id, [], ["INBOX", "UNREAD"]);
  assert.equal((await app.service.listInbox(5))[0].id, item.id);
});

test("a failed move is reported and leaves the email in the inbox", async (t) => {
  await start(t, { folders: { INBOX: "", Archive: "\\Archive" } });
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Stay" }));
  await connect();
  const [item] = await app.service.listInbox(5);
  server.state.refuse.add("UID MOVE");
  await assert.rejects(app.service.modifyMessage(item.id, ["INBOX"]), /didn’t move/);
  assert.deepEqual(server.subjects("INBOX"), ["Stay"]);
});

test("a similar Message-ID is never mistaken for the email", async (t) => {
  await start(t);
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Right", body: "Right" }));
  await connect();
  const [item] = await app.service.listInbox(5);
  server.add("INBOX", mail({ id: "data@x", from: "ana@x.test", subject: "Wrong", body: "Wrong" }));
  assert.equal(await app.service.getMessageBody(item.id), "Right");
  await app.service.modifyMessage(item.id, ["INBOX"]);
  assert.deepEqual(server.subjects("INBOX"), ["Wrong"]);
  server.state.folders.get("Archive").messages.length = 0;
  await assert.rejects(app.service.getMessageBody(item.id), /no longer in your mailbox/);
});

test("an email without a Message-ID still opens and archives from the inbox", async (t) => {
  await start(t);
  server.add("INBOX", mail({ from: "ana@x.test", subject: "Bare", body: "Text" }));
  await connect();
  const [item] = await app.service.listInbox(5);
  assert.equal(await app.service.getMessageBody(item.id), "Text");
  await app.service.modifyMessage(item.id, ["INBOX"]);
  assert.deepEqual(server.subjects("Archive"), ["Bare"]);
});

test("a reply threads, goes to Reply-To and is filed in Sent once", async (t) => {
  await start(t);
  server.add(
    "INBOX",
    mail({
      id: "second@x",
      from: "ana@x.test",
      subject: "Plan",
      headers: { "Reply-To": "team@x.test", References: "<first@x>" },
    }),
  );
  await connect();
  const [item] = await app.service.listInbox(5);
  const context = await app.service.getReplyContext(item.id);
  assert.equal(context.to, "team@x.test");
  assert.equal(context.references, "<first@x> <second@x>");
  assert.equal(context.threadId, item.threadId);
  await app.service.sendMail({
    to: [context.to],
    cc: ["Ana <ana@x.test>"],
    subject: "Re: Plan",
    body: "Yes",
    inReplyTo: context.messageId,
    references: context.references,
  });
  assert.equal(server.state.sent.length, 1);
  assert.equal(server.state.sent[0].from, "me@example.test");
  assert.deepEqual(server.state.sent[0].to, ["team@x.test", "ana@x.test"]);
  assert.match(server.state.sent[0].raw, /In-Reply-To: <second@x>/);
  assert.deepEqual(server.subjects("Sent"), ["Re: Plan"]);
  const { draftId } = await app.service.createReplyDraft(item.id, "Draft text");
  assert.ok(draftId);
  assert.deepEqual(server.subjects("Drafts"), ["Re: Plan"]);
});

test("a sent email that can't be filed still counts as sent", async (t) => {
  await start(t);
  await connect();
  server.state.refuse.add("APPEND");
  await app.service.sendMail({ to: ["ana@x.test"], subject: "Hi", body: "Hi" });
  assert.equal(server.state.sent.length, 1);
  assert.equal(fixture.warnings.length, 1);
});

test("a refused recipient fails the send and files nothing", async (t) => {
  await start(t);
  await connect();
  server.state.refuse.add("RCPT");
  await assert.rejects(
    app.service.sendMail({ to: ["nobody@x.test"], subject: "Hi", body: "Hi" }),
    /No such person|recipients were rejected/,
  );
  assert.deepEqual(server.subjects("Sent"), []);
});

test("a send reports the recipients the server refused when others got it", async (t) => {
  await start(t);
  await connect();
  server.state.unknown.add("gone@x.test");
  const message = { to: ["ana@x.test", "gone@x.test"], subject: "Hi", body: "Hi" };
  assert.deepEqual(await app.service.sendMail(message), ["gone@x.test"]);
  assert.deepEqual(server.state.sent[0].to, ["ana@x.test"]);
  assert.deepEqual(server.subjects("Sent"), ["Hi"]);
  assert.deepEqual(await app.service.sendMail({ ...message, to: ["ana@x.test"] }), []);
});

test("a server that can't search headers still opens inbox mail, but can't snooze it", async (t) => {
  await start(t);
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Hello", body: "Text" }));
  server.add("INBOX", mail({ from: "ana@x.test", subject: "Bare" }));
  await connect();
  const listed = await app.service.listInbox(5);
  const item = listed.find((message) => message.subject === "Hello");
  const bare = listed.find((message) => message.subject === "Bare");
  assert.equal(await app.service.canFindLater(item.id), true);
  assert.equal(await app.service.canFindLater(bare.id), false);
  server.state.noHeaderSearch = true;
  assert.equal(await app.service.canFindLater(item.id), false);
  assert.equal(await app.service.getMessageBody(item.id), "Text");

  // A rebuilt mailbox numbers its mail again, so the old place could be another email.
  server.state.folders.get("INBOX").validity += 1;
  server.drop();
  await assert.rejects(app.service.getMessageBody(item.id), /no longer in your mailbox/);
});

test("with UIDPLUS but no MOVE, archiving erases only the email it moved", async (t) => {
  await start(t, { capabilities: ["UIDPLUS"] });
  server.add("INBOX", mail({ id: "old@x", from: "ana@x.test", subject: "Marked elsewhere" }), [
    "\\Deleted",
  ]);
  server.add("INBOX", mail({ id: "b@x", from: "ana@x.test", subject: "Move" }));
  await connect();
  const [item] = await app.service.listInbox(5);
  await app.service.modifyMessage(item.id, ["INBOX"]);
  assert.deepEqual(server.subjects("Archive"), ["Move"]);
  const left = server.state.folders.get("INBOX").messages;
  assert.equal(left.length, 1);
  assert.match(left[0].raw, /Marked elsewhere/);
  assert.ok(!server.state.commands.includes("EXPUNGE"));
});

test("a failed folder list closes the connection it opened", async (t) => {
  await start(t);
  await connect();
  server.state.refuse.add("LIST");
  await assert.rejects(app.service.listInbox(5));
  server.state.refuse.clear();
  assert.deepEqual(await app.service.listInbox(5), []);
  assert.equal(server.state.open(), 1);
});

test("follow-ups see a reply in any folder, but not the user's own or an older one", async (t) => {
  await start(t, {
    folders: { INBOX: "", Sent: "\\Sent", Clients: "", Junk: "\\Junk" },
  });
  const threading = { References: "<first@x>" };
  server.add("INBOX", mail({ id: "first@x", from: "ana@x.test", subject: "Q", date: ago(50) }));
  await connect();
  const [item] = await app.service.listInbox(5);
  const asked = ago(10).getTime();
  const replied = () => app.service.threadHasReplyAfter(item.threadId, asked, "other@google.test");
  const reply = (id, from, hours) =>
    mail({ id, from, subject: "Re: Q", date: ago(hours), headers: threading });
  server.add("INBOX", reply("early@x", "ana@x.test", 20));
  server.add("INBOX", reply("mine@x", "me@example.test", 2));
  server.add("Sent", reply("mine2@x", "alias@example.test", 2));
  assert.equal(await replied(), false);
  server.add("Clients", reply("late@x", "ana@x.test", 1));
  assert.equal(await replied(), true);
});

test("related mail covers sent mail and folders, and can show one email per conversation", async (t) => {
  await start(t, { folders: { INBOX: "", Sent: "\\Sent", Clients: "", Trash: "\\Trash" } });
  const person = "Ana <ana@x.test>";
  server.add("INBOX", mail({ id: "1@x", from: person, subject: "One", date: ago(5) }));
  server.add(
    "INBOX",
    mail({
      id: "2@x",
      from: person,
      subject: "Re: One",
      date: ago(4),
      headers: { References: "<1@x>" },
    }),
  );
  server.add(
    "Sent",
    mail({ id: "3@x", from: "me@example.test", to: person, subject: "Three", date: ago(3) }),
  );
  server.add("Clients", mail({ id: "4@x", from: person, subject: "Four", date: ago(2) }));
  server.add("Trash", mail({ id: "5@x", from: person, subject: "Binned", date: ago(1) }));
  server.add("INBOX", mail({ id: "6@x", from: person, subject: "Ancient", date: ago(24 * 90) }));
  await connect();
  const subjects = async (...args) =>
    (await app.service.searchRelatedMail(...args)).map((message) => message.subject);
  assert.deepEqual(await subjects(["ana@x.test"], ""), ["Four", "Three", "Re: One", "One"]);
  assert.deepEqual(await subjects(["ana@x.test"], "", true), ["Four", "Three", "Re: One"]);
  assert.deepEqual(await subjects([], "three"), ["Three"]);
  assert.deepEqual(await subjects([], ""), []);
});

test("subscriptions read list headers from received mail", async (t) => {
  await start(t);
  const headers = {
    "List-Unsubscribe": "<https://news.test/u>",
    "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
  };
  server.add("INBOX", mail({ id: "n@x", from: "News <n@news.test>", subject: "N", headers }));
  server.add("Sent", mail({ id: "s@x", from: "me@example.test", subject: "S", headers }));
  await connect();
  const messages = await app.service.listSubscriptionMessages();
  assert.equal(messages.length, 1);
  assert.equal(messages[0].listUnsubscribe, "<https://news.test/u>");
  assert.equal(messages[0].listUnsubscribePost, "List-Unsubscribe=One-Click");
});

test("a search the server refuses is an error, not an empty inbox", async (t) => {
  await start(t);
  await connect();
  server.state.refuse.add("UID SEARCH");
  await assert.rejects(app.service.listInbox(5), /couldn’t finish the search/);
});

test("IDs from another account are refused", async (t) => {
  await start(t);
  server.add("INBOX", mail({ id: "a@x", from: "ana@x.test", subject: "Hello" }));
  await connect();
  await assert.rejects(
    app.service.modifyMessage("imap:000000000000:m:a@x", ["INBOX"]),
    /different account/,
  );
  await assert.rejects(app.service.getMessageBody("18c2f0a1b2c3d4e5"), /different account/);
  // "No reply" would be a guess about a conversation this account doesn't have.
  for (const thread of ["18c2f0a1b2c3d4e5", "imap:000000000000:first@x"])
    await assert.rejects(app.service.threadHasReplyAfter(thread, 0, null), /different account/);
  assert.deepEqual(server.subjects("INBOX"), ["Hello"]);
});

test("Gmail's saved password is kept while another account is used, and used again after", async (t) => {
  await start(t);
  fixture.google = { connected: true, email: "me@gmail.test" };
  await app.gmailAccount.saveGmailCredentials({
    email: "me@gmail.test",
    password: "abcdefghijklmnop",
  });
  assert.equal(await app.service.otherMailScope(), null);
  await connect();
  assert.notEqual(await app.service.otherMailScope(), null);
  assert.equal((await app.gmail.getGmailStatus()).connected, true);
  await app.imap.disconnectMailAccount();
  assert.equal(await app.service.otherMailScope(), null);
  assert.equal((await app.gmail.getGmailStatus()).connected, true);
});

test("a Keychain that is locked at first doesn't lose the account", async (t) => {
  await start(t);
  await connect();
  app = await openDayBoard();
  fixture.locked = true;
  const status = await app.imap.getMailAccountStatus();
  assert.deepEqual([status.connected, status.unreadable], [false, true]);
  // Mail waits. Gmail must not take over, or a send could start in one account and end in another.
  const sent = server.state.sent.length;
  for (const act of [
    () => app.service.otherMailScope(),
    () => app.service.listInbox(5),
    () => app.service.sendMail({ to: ["ana@x.test"], subject: "Hi", body: "Hi" }),
  ])
    await assert.rejects(
      act(),
      /couldn't read your saved email account\. Quit and reopen DayBoard\./,
    );
  assert.equal(server.state.sent.length, sent);
  fixture.locked = false;
  assert.equal((await app.imap.getMailAccountStatus()).email, "me@example.test");
});

test("a damaged account file is reported, and disconnecting clears it", async () => {
  for (const text of ["{}", "not JSON"]) {
    await writeFile(accountFile, [...text].reverse().join(""));
    app = await openDayBoard();
    await assert.rejects(app.service.otherMailScope(), /couldn't read/);
    assert.equal((await app.imap.getMailAccountStatus()).unreadable, true);
  }
  assert.ok(fixture.warnings.length);
  await app.imap.disconnectMailAccount();
  assert.equal(await app.service.otherMailScope(), null);
  assert.equal((await app.imap.getMailAccountStatus()).unreadable, undefined);
});
