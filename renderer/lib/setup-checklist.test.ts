import assert from "node:assert/strict";
import test from "node:test";

import type { AccountsStatus } from "../../main/shared-types";
import {
  setupChecklistShown,
  setupComplete,
  setupProgress,
  setupSteps,
  type SetupInput,
} from "./setup-checklist";

function accounts(overrides: Partial<AccountsStatus> = {}): AccountsStatus {
  return {
    google: {
      hasCredentials: true,
      connected: false,
      email: null,
      clientIdHint: null,
      missingAccess: [],
    },
    gmail: { connected: false, email: null, rejected: false },
    reminders: "not-determined",
    calendar: "not-determined",
    ...overrides,
  };
}

const google = (connected: boolean, hasCredentials = true): AccountsStatus["google"] => ({
  ...accounts().google,
  connected,
  hasCredentials,
});

function steps(overrides: Partial<SetupInput> = {}) {
  return setupSteps({ accounts: accounts(), openAtLogin: false, aiEnabled: false, ...overrides });
}

test("a new install is offered the one-click sources before Google", () => {
  assert.deepEqual(
    steps().map((step) => step.id),
    ["reminders", "calendar", "google", "login", "ai"],
  );
  assert.equal(
    steps().every((step) => !step.done),
    true,
  );
});

test("another email account finishes the email step without Google", () => {
  const otherMail = {
    connected: true,
    email: "me@example.test",
    rejected: false,
    provider: "other" as const,
    scope: "imap:0123456789ab",
  };
  const email = (overrides: Partial<AccountsStatus>) =>
    steps({ accounts: accounts(overrides) }).find((step) => step.id === "gmail");
  assert.equal(email({ otherMail })?.done, true);
  assert.equal(email({ otherMail, google: google(true) })?.done, true);
  assert.equal(email({ otherMail: { ...otherMail, connected: false, rejected: true } }), undefined);
});

test("Gmail is a step only once Google is signed in", () => {
  const signedIn = steps({ accounts: accounts({ google: google(true) }) });
  assert.deepEqual(
    signedIn.map((step) => step.id),
    ["reminders", "calendar", "google", "gmail", "login", "ai"],
  );
  assert.equal(signedIn.find((step) => step.id === "google")?.done, true);
  assert.equal(signedIn.find((step) => step.id === "gmail")?.done, false);
});

test("a build without a Google client doesn't list a sign-in it can't offer", () => {
  assert.deepEqual(
    steps({ accounts: accounts({ google: google(false, false) }) }).map((step) => step.id),
    ["reminders", "calendar", "login", "ai"],
  );
});

test("open at login is left out until macOS has answered", () => {
  assert.equal(
    steps({ openAtLogin: undefined }).some((step) => step.id === "login"),
    false,
  );
  assert.equal(steps({ openAtLogin: true }).find((step) => step.id === "login")?.done, true);
});

test("AI is listed but never holds the checklist open", () => {
  const all = steps({
    accounts: accounts({
      google: google(true),
      gmail: { connected: true, email: "you@example.com", rejected: false },
      reminders: "full-access",
      calendar: "full-access",
    }),
    openAtLogin: true,
  });
  assert.deepEqual(setupProgress(all), { done: 5, total: 5 });
  assert.equal(setupComplete(all), true);
  assert.equal(all.find((step) => step.id === "ai")?.done, false);

  const partial = steps({ accounts: accounts({ reminders: "full-access" }), aiEnabled: true });
  assert.deepEqual(setupProgress(partial), { done: 1, total: 4 });
  assert.equal(setupComplete(partial), false);
});

test("an empty board always shows the checklist; after that only while it's on", () => {
  const some = accounts({ reminders: "full-access" });
  assert.equal(setupChecklistShown({ accounts: undefined, enabled: true, demo: false }), false);
  assert.equal(setupChecklistShown({ accounts: accounts(), enabled: false, demo: false }), true);
  assert.equal(setupChecklistShown({ accounts: accounts(), enabled: true, demo: false }), true);
  assert.equal(setupChecklistShown({ accounts: some, enabled: true, demo: false }), true);
  assert.equal(setupChecklistShown({ accounts: some, enabled: false, demo: false }), false);
  assert.equal(setupChecklistShown({ accounts: accounts(), enabled: true, demo: true }), false);
});
