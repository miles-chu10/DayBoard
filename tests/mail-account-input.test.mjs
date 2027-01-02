import assert from "node:assert/strict";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const { parseMailAccountInput } = await loadTs("main/services/mail-account-input.ts");
const { providerForEmail, unsupportedMail } = await loadTs("shared/mail-providers.ts");

const input = (overrides = {}) => ({
  provider: "other",
  email: " me@example.test ",
  password: "a b c",
  imap: { host: " IMAP.example.test ", port: 993 },
  smtp: { host: "smtp.example.test", port: 465 },
  ...overrides,
});

test("the form is tidied, and a password keeps its spaces unless the provider only groups it", () => {
  assert.deepEqual(parseMailAccountInput(input()), {
    provider: "other",
    email: "me@example.test",
    password: "a b c",
    username: "",
    imap: { host: "imap.example.test", port: 993 },
    smtp: { host: "smtp.example.test", port: 465 },
  });
  assert.equal(parseMailAccountInput(input({ provider: "yahoo" })).password, "abc");
});

test("a mistake is named, and nothing malformed gets through", () => {
  const refuses = (overrides, message) =>
    assert.throws(() => parseMailAccountInput(input(overrides)), message);
  refuses({ provider: "outlook" }, /"provider"/);
  refuses({ email: "me" }, /full email address/);
  refuses({ email: "me@example.test\r\nBCC: x@y.z" }, /full email address/);
  refuses({ password: "  " }, /Enter the password/);
  refuses({ password: 5 }, /"password"/);
  refuses({ username: "x".repeat(321) }, /"username"/);
  refuses({ imap: undefined }, /incoming \(IMAP\) server/);
  refuses({ imap: { host: "imap.example.test/path", port: 993 } }, /incoming \(IMAP\) server/);
  for (const port of ["465", 0, 65_536, 1.5, Number.NaN])
    refuses({ smtp: { host: "smtp.example.test", port } }, /outgoing \(SMTP\) port/);
});

test("the provider is known only from addresses that are always with it", () => {
  assert.equal(providerForEmail("me@ME.com")?.id, "icloud");
  assert.equal(providerForEmail("me@example.test"), undefined);
});

test("Microsoft and Gmail are recognized by address or by server, lookalikes are not", () => {
  for (const email of ["a@outlook.com", "a@hotmail.co.uk", "a@live.com", "a@msn.com"])
    assert.match(unsupportedMail(email), /Microsoft/);
  assert.match(unsupportedMail("a@example.test", ["Outlook.Office365.com"]), /Microsoft/);
  assert.match(unsupportedMail("a@example.test", ["imap.gmail.com"]), /sign in with Google/);
  assert.equal(unsupportedMail("a@notoutlook.com", ["imap.myoutlook.com"]), null);
});
