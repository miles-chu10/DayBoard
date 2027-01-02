import assert from "node:assert/strict";
import test from "node:test";
import type { SourceResult } from "@main/shared-types";

import { sourceHealth } from "./source-health";

const signedOut = {
  google: { connected: false },
  gmail: { email: null, rejected: false },
};
const signedIn = { google: { connected: true }, gmail: { email: null, rejected: false } };
const health = (
  data: SourceResult<unknown> | undefined,
  accounts: Parameters<typeof sourceHealth>[1] = signedOut,
  isError = false,
) => sourceHealth({ isError, data }, accounts);

test("a source nobody has connected is not a problem", () => {
  const states: SourceResult<unknown>[] = [
    { state: "needs-setup" },
    { state: "not-connected" },
    { state: "mail-not-connected" },
    { state: "no-access", access: "not-determined" },
  ];
  for (const data of states) assert.equal(health(data), "not-connected", JSON.stringify(data));
  // The account status can still be loading when the first source answers.
  assert.equal(health({ state: "not-connected" }, undefined), "not-connected");
  // Google is connected, but Gmail's own app password was never added.
  assert.equal(health({ state: "mail-not-connected" }, signedIn), "not-connected");
});

test("a connection that stopped working still needs attention", () => {
  assert.equal(health({ state: "not-connected" }, signedIn), "problem");
  assert.equal(health({ state: "not-granted" }, signedIn), "problem");
  assert.equal(
    health(
      { state: "mail-not-connected" },
      { google: { connected: true }, gmail: { email: "a@example.com", rejected: true } },
    ),
    "problem",
  );
  // The account status can predate the rejection; a saved password is enough to know.
  assert.equal(
    health(
      { state: "mail-not-connected" },
      { google: { connected: true }, gmail: { email: "a@example.com", rejected: false } },
    ),
    "problem",
  );
  // So is a saved password for an email account that isn't Gmail.
  assert.equal(
    health(
      { state: "mail-not-connected" },
      { ...signedOut, otherMail: { email: "me@example.test" } },
    ),
    "problem",
  );
  // macOS access was asked for and is off: it may have worked until someone turned it off.
  for (const access of ["denied", "restricted", "unknown"] as const)
    assert.equal(health({ state: "no-access", access }), "problem", access);
  // Without the account status, an expired sign-in can't be told from one never made.
  assert.equal(health({ state: "not-connected" }, null), "problem");
  assert.equal(health({ state: "mail-not-connected" }, null), "problem");
});

test("failed, stale and partial loads still need attention", () => {
  assert.equal(health(undefined, signedOut, true), "problem");
  assert.equal(health({ state: "ok", items: [] }, signedIn, true), "problem");
  assert.equal(health({ state: "ok", items: [], refreshError: "offline" }), "problem");
  assert.equal(
    health({ state: "ok", items: [], coverage: { complete: false, loaded: 0 } as never }),
    "problem",
  );
});

test("working, loading and switched-off sources raise nothing", () => {
  assert.equal(health({ state: "ok", items: [] }), "ok");
  assert.equal(health(undefined), "loading");
  assert.equal(health({ state: "disabled" }), "ok");
});
