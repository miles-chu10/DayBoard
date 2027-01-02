import { expect, test, type Page } from "@playwright/test";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { mail, makeCertificate, startMockMail } from "../tests/helpers/mock-mail-server.mjs";
import {
  createEmptyProfile,
  launchEmptyProfile,
  waitForWindowReady,
  type DemoApp,
} from "./fixtures";
import type { DayboardBridge } from "../shared/bridge-protocol";

type AppGlobal = typeof globalThis & { dayboard: DayboardBridge };

const PASSWORD = "correct-password";

/** An empty profile showing only mail, which has nothing to load until the mock account is added. */
async function mailProfile(): Promise<string> {
  const profile = await createEmptyProfile();
  const file = path.join(profile, "settings.json");
  const settings = JSON.parse(await readFile(file, "utf8"));
  settings.sources.mail = { enabled: true };
  await writeFile(file, JSON.stringify(settings));
  return profile;
}

/** A stand-in for the Swift helper that says macOS hasn't been asked for access. */
async function fakeHelper(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), "dayboard-helper-"));
  await mkdir(path.join(root, "resources", "bin"), { recursive: true });
  await writeFile(
    path.join(root, "resources", "bin", "reminders-helper"),
    `#!/bin/sh
while read -r line; do
  id=$(printf '%s' "$line" | sed 's/.*"id":"\\([^"]*\\)".*/\\1/')
  printf '{"id":"%s","ok":true,"result":"not-determined"}\\n' "$id"
done
`,
    { mode: 0o755 },
  );
  return root;
}

/** Launches without touching this computer's Keychain or its Reminders and Calendar access. */
async function launch(profile: string, certFile: string, helper: string): Promise<DemoApp> {
  const demo = await launchEmptyProfile(profile, { NODE_EXTRA_CA_CERTS: certFile });
  await demo.app.evaluate(({ app, safeStorage }, root) => {
    app.getAppPath = () => root;
    const flip = (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0x5a));
    safeStorage.isEncryptionAvailable = () => true;
    safeStorage.encryptString = (text) => flip(Buffer.from(text));
    safeStorage.decryptString = (bytes) => flip(bytes).toString();
  }, helper);
  await demo.page.reload();
  await waitForWindowReady(demo.page);
  return demo;
}

const sidebarInbox = (page: Page) =>
  page
    .getByRole("button")
    .filter({ has: page.getByText("Inbox", { exact: true }) })
    .first();

async function openInbox(page: Page) {
  const welcome = page.getByRole("button", { name: /^(Skip|Close)/ }).first();
  if (await welcome.isVisible().catch(() => false)) await welcome.click();
  await sidebarInbox(page).click();
}

test("connects, reads, replies from and disconnects an email account that isn't Gmail", async ({
  playwright: _playwright,
}, testInfo) => {
  const certificate = makeCertificate();
  const server = await startMockMail({ certificate });
  const sender = "Alex Kim <alex@example.org>";
  server.add(
    "INBOX",
    mail({ id: "hello@x", from: sender, subject: "Site visit", body: "Is Thursday good?" }),
  );
  server.add(
    "INBOX",
    mail({ id: "old@x", from: sender, subject: "Old invoice", body: "Paid, thanks." }),
  );
  const helper = await fakeHelper();
  let demo = await launch(await mailProfile(), certificate.certFile, helper);
  const shot = (name: string) =>
    demo.page.screenshot({
      path: testInfo.outputPath(`other-email-${name}.png`),
      animations: "disabled",
    });
  try {
    let { page } = demo;
    await openInbox(page);
    await shot("gate");
    await page.getByRole("button", { name: "Use Another Email Account" }).click();
    const dialog = page.getByTestId("mail-account-connect");
    await dialog.getByLabel("Email address").fill("me@outlook.com");
    await expect(dialog.getByText(/can’t connect Outlook, Hotmail or Microsoft 365/)).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Connect Email" })).toBeDisabled();
    await shot("outlook");

    await dialog.getByLabel("Email address").fill("me@icloud.com");
    await expect(dialog.getByLabel("App-specific password")).toBeVisible();
    await shot("icloud");

    await dialog.getByLabel("Email address").fill("me@example.test");
    await dialog.getByLabel("Email provider").click();
    await page.getByRole("option", { name: "Other (IMAP)" }).click();
    await dialog.getByLabel("Password", { exact: true }).fill("wrong");
    await dialog.getByLabel("Incoming (IMAP) server").fill("localhost");
    await dialog.getByLabel("Incoming (IMAP) port").fill(String(server.imap.port));
    await dialog.getByLabel("Outgoing (SMTP) server").fill("localhost");
    await dialog.getByLabel("Outgoing (SMTP) port").fill(String(server.smtp.port));
    await dialog.getByRole("button", { name: "Connect Email" }).click();
    await expect(dialog.getByText(/didn’t accept that password/)).toBeVisible();
    await shot("wrong-password");

    // Cancelling while the servers are still checked connects nothing.
    let release = () => {};
    server.state.holdLogin = new Promise((resolve) => (release = resolve));
    const logins = server.state.logins.length;
    await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await dialog.getByRole("button", { name: "Connect Email" }).click();
    await expect.poll(() => server.state.holdLogin).toBeNull();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    release();
    // Both servers accepted it by now, so only the cancel keeps it from being saved.
    await expect.poll(() => server.state.logins.length).toBe(logins + 2);
    await page.waitForTimeout(500);
    expect(await readdir(demo.profile)).not.toContain("mail-account.bin");

    await page.getByRole("button", { name: "Use Another Email Account" }).click();
    await expect(dialog.getByLabel("Email address")).toHaveValue("");
    await dialog.getByLabel("Email address").fill("me@example.test");
    await dialog.getByLabel("Email provider").click();
    await page.getByRole("option", { name: "Other (IMAP)" }).click();
    await dialog.getByLabel("Incoming (IMAP) server").fill("localhost");
    await dialog.getByLabel("Incoming (IMAP) port").fill(String(server.imap.port));
    await dialog.getByLabel("Outgoing (SMTP) server").fill("localhost");
    await dialog.getByLabel("Outgoing (SMTP) port").fill(String(server.smtp.port));
    await dialog.getByLabel("Password", { exact: true }).fill(PASSWORD);
    await dialog.getByRole("button", { name: "Connect Email" }).click();
    await expect(dialog).toHaveCount(0);
    const row = page.getByRole("button", { name: "Open email from Alex Kim" });
    await expect(row).toHaveCount(2);
    await shot("inbox");

    await row.filter({ hasText: "Site visit" }).click();
    await expect(page.getByText("Is Thursday good?").last()).toBeVisible();
    await expect(page.getByRole("button", { name: "Open in Gmail" })).toHaveCount(0);
    await expect(page.getByText("Loading message…")).toHaveCount(0);
    await shot("detail");
    await page.getByRole("button", { name: "Reply", exact: true }).last().click();
    const reply = page.getByRole("dialog");
    await reply.getByRole("textbox").last().fill("Thursday works.");
    await reply.getByRole("button", { name: "Send", exact: true }).click();
    await expect.poll(() => server.state.sent.length, { timeout: 30_000 }).toBe(1);
    const [headers, body] = server.state.sent[0].raw.split("\r\n\r\n");
    expect(headers).toContain("In-Reply-To: <hello@x>");
    expect(Buffer.from(body, "base64").toString()).toContain("Thursday works.");

    // An address the server turns away is named, though the email went to the others.
    server.state.unknown.add("gone@example.org");
    await expect(reply).toHaveCount(0);
    await page.getByRole("button", { name: "New email" }).click();
    const compose = page.getByRole("dialog", { name: "New Email" });
    await compose.getByLabel("To", { exact: true }).fill("alex@example.org, gone@example.org");
    await compose.getByLabel("Message", { exact: true }).fill("See you then.");
    await compose.getByRole("button", { name: "Send", exact: true }).click();
    await expect(page.getByText("Sent, but not to gone@example.org")).toBeVisible({
      timeout: 30_000,
    });
    await shot("refused-recipient");
    expect(server.state.sent[1].to).toEqual(["alex@example.org"]);

    // The account is still there after a restart.
    const { profile } = demo;
    await demo.close(false);
    demo = await launch(profile, certificate.certFile, helper);
    page = demo.page;
    await openInbox(page);
    await expect(page.getByRole("button", { name: "Open email from Alex Kim" })).toHaveCount(2);

    // A refused password asks for a new one instead of showing an empty inbox.
    server.state.refuseLogin = "[AUTHENTICATIONFAILED] Invalid credentials";
    server.drop();
    await page
      .getByRole("button", { name: /^Refresh/ })
      .first()
      .click();
    await expect(page.getByText("Email Needs a New Password")).toBeVisible();
    await expect(sidebarInbox(page)).toContainText("Needs a new password");
    await page.emulateMedia({ colorScheme: "dark" });
    await shot("rejected");
    await page.emulateMedia({ colorScheme: null });
    await page.getByRole("button", { name: "Enter a New Password" }).click();
    await expect(dialogIn(page).getByLabel("Email address", { exact: true })).toHaveValue(
      "me@example.test",
    );
    await expect(dialogIn(page).getByLabel("Incoming (IMAP) server")).toHaveValue("localhost");
    // Another address never keeps this account's servers, so its password can't go to them.
    const address = dialogIn(page).getByLabel("Email address", { exact: true });
    await address.fill("someone@icloud.com");
    await expect(dialogIn(page).getByLabel("App-specific password")).toBeVisible();
    await dialogIn(page).getByRole("button", { name: "Change server settings" }).click();
    await expect(dialogIn(page).getByLabel("Incoming (IMAP) server")).toHaveValue(
      "imap.mail.me.com",
    );
    await shot("changed-address");
    await address.fill("me@example.test");
    await expect(dialogIn(page).getByLabel("Incoming (IMAP) server")).toHaveValue("localhost");
    server.state.refuseLogin = "";
    await dialogIn(page).getByLabel("Password", { exact: true }).fill(PASSWORD);
    await dialogIn(page).getByRole("button", { name: "Connect Email" }).click();
    await expect(page.getByRole("button", { name: "Open email from Alex Kim" })).toHaveCount(2);

    let settings = await openSources(demo);
    let section = settings.locator("#settings-search-other-email");
    await expect(section.getByText("me@example.test")).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await settings.screenshot({ path: testInfo.outputPath("other-email-settings.png") });

    // A saved account that can't be decrypted stops mail and can still be disconnected.
    await demo.close(false);
    await writeFile(path.join(profile, "mail-account.bin"), "damaged");
    demo = await launch(profile, certificate.certFile, helper);
    page = demo.page;
    await openInbox(page);
    await expect(page.getByText(/couldn't read your saved email account/).first()).toBeVisible({
      timeout: 30_000,
    });
    await shot("unreadable");
    settings = await openSources(demo);
    section = settings.locator("#settings-search-other-email");
    await expect(section.getByText("Can’t be read")).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await settings.screenshot({ path: testInfo.outputPath("unreadable-settings.png") });
    await section.getByRole("button", { name: "Disconnect" }).click();
    await expect(section.getByText("Not connected")).toBeVisible();
    await expect(page.getByRole("button", { name: "Use Another Email Account" })).toBeVisible();
    await expect.poll(() => readdir(profile)).not.toContain("mail-account.bin");
    expect(demo.errors).toEqual([]);
  } finally {
    await demo.close();
    await server.close();
    certificate.remove();
    await rm(helper, { recursive: true, force: true });
  }
});

async function openSources(demo: Awaited<ReturnType<typeof launch>>) {
  await demo.page.evaluate(() =>
    (globalThis as AppGlobal).dayboard.ipc.invoke("window:openSettings", { tab: "sources" }),
  );
  const isSettings = (window: Page) => /settings-window/.test(window.url());
  await expect.poll(() => demo.app.windows().some(isSettings)).toBe(true);
  return demo.app.windows().find(isSettings)!;
}

const dialogIn = (page: Page) => page.getByTestId("mail-account-connect");
