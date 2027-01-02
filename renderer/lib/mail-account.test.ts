import assert from "node:assert/strict";
import test from "node:test";

import type { AccountsStatus } from "../../main/shared-types";
import {
  emailTaskNotes,
  gmailMessageUrl,
  mailAddress,
  mailScope,
  ownAddresses,
} from "./mail-account";

const gmailOnly: AccountsStatus = {
  google: {
    hasCredentials: true,
    connected: true,
    email: "Me@gmail.com",
    clientIdHint: null,
    missingAccess: [],
  },
  gmail: { connected: true, email: "me@gmail.com", rejected: false },
  reminders: "full-access",
  calendar: "full-access",
};
const withOther: AccountsStatus = {
  ...gmailOnly,
  otherMail: {
    connected: true,
    email: "Me@example.test",
    rejected: false,
    provider: "other",
    scope: "imap:0123456789ab",
  },
};

test("mail belongs to the other account while there is one", () => {
  assert.equal(mailAddress(gmailOnly), "Me@gmail.com");
  assert.equal(mailAddress(withOther), "Me@example.test");
  assert.equal(mailScope(gmailOnly, "google:abc"), "google:abc");
  assert.equal(mailScope(withOther, "google:abc"), "imap:0123456789ab");
  assert.deepEqual(ownAddresses(withOther), ["me@gmail.com", "me@example.test"]);
  assert.deepEqual(ownAddresses(undefined), []);
});

test("only Gmail's emails link to Gmail", () => {
  const email = { subject: "Site visit", threadId: "18c2f" };
  const url = "https://mail.google.com/mail/?authuser=me%40gmail.com#all/18c2f";
  assert.equal(gmailMessageUrl(email, "me@gmail.com"), url);
  assert.equal(emailTaskNotes(email, "me@gmail.com"), `From email: Site visit\n${url}`);
  const other = { ...email, threadId: "imap:0123456789ab:m:<hello@x>" };
  assert.equal(gmailMessageUrl(other, "me@gmail.com"), null);
  assert.equal(emailTaskNotes(other, "me@gmail.com"), "From email: Site visit");
});
