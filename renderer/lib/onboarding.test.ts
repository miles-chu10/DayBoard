import assert from "node:assert/strict";
import test from "node:test";

import {
  aiPlanCopy,
  canStartCliSignIn,
  ONBOARDING_STEPS,
  providerIndicator,
  providerReady,
} from "./onboarding";

test("the welcome walks through welcome, connect, AI and done, in that order", () => {
  assert.deepEqual(ONBOARDING_STEPS, ["welcome", "connect", "ai", "done"]);
});

test("the AI step explains the trial without a price, and stays quiet where nothing is sold", () => {
  const trial = aiPlanCopy({ state: "trial", daysLeft: 14 });
  assert.match(trial ?? "", /^Your AI trial has 14 days left, counted from the first time/);
  assert.match(trial ?? "", /one-time purchase\. Everything else in DayBoard stays free\.$/);
  assert.doesNotMatch(trial ?? "", /\$/);
  assert.match(aiPlanCopy({ state: "trial", daysLeft: 1 }) ?? "", /has 1 day left/);
  assert.match(aiPlanCopy({ state: "expired" }) ?? "", /^Your AI trial has ended\./);
  assert.equal(
    aiPlanCopy({ state: "licensed", keyHint: "ABCD" }),
    "DayBoard Pro is unlocked on this Mac.",
  );
  for (const status of [
    { state: "invalid", message: "Revoked.", keyHint: "ABCD" },
    { state: "network-error", keyHint: "ABCD", lastValidatedAt: "2026-11-01T00:00:00Z" },
    { state: "unreadable" },
  ] as const) {
    assert.match(aiPlanCopy(status) ?? "", /needs attention\. Open Settings → License/);
  }
  assert.equal(aiPlanCopy({ state: "disabled" }), null);
  assert.equal(aiPlanCopy({ state: "unconfigured" }), null);
  assert.equal(aiPlanCopy(undefined), null);
});

test("each command-line tool shows whether it's ready", () => {
  assert.deepEqual(providerIndicator(undefined), { variant: "loading", text: "Checking…" });
  assert.deepEqual(providerIndicator({ ok: true, version: "2.1.0" }), {
    variant: "success",
    text: "Installed",
  });
  assert.deepEqual(providerIndicator({ ok: true, version: "2.1.0", signedIn: null }), {
    variant: "success",
    text: "Installed",
  });
  assert.deepEqual(providerIndicator({ ok: true, version: "2.1.0", signedIn: true }), {
    variant: "success",
    text: "Signed in",
  });
  assert.deepEqual(providerIndicator({ ok: false, reason: "not-logged-in", message: "" }), {
    variant: "warning",
    text: "Not signed in",
  });
  assert.deepEqual(providerIndicator({ ok: false, reason: "missing", message: "" }), {
    variant: "error",
    text: "Not installed",
  });
  assert.deepEqual(
    providerIndicator({ ok: false, reason: "failed", message: "" }).text,
    "Unavailable",
  );
});

test("ChatGPT setup requires a confirmed sign-in and only starts login from signed out", () => {
  const confirmed = { ok: true, version: "codex-cli 0.172.0", signedIn: true } as const;
  const installed = { ...confirmed, signedIn: null };
  const signedOut = { ok: false, reason: "not-logged-in", message: "Sign in." } as const;
  const otherLogin = { ok: false, reason: "other-login", message: "API key in use." } as const;
  const unavailable = { ok: false, reason: "failed", message: "Check failed." } as const;
  const missing = { ok: false, reason: "missing", message: "Install Codex." } as const;
  assert.equal(providerReady("codex", confirmed), true);
  assert.equal(canStartCliSignIn("codex", signedOut), true);
  for (const status of [confirmed, installed, otherLogin, unavailable, missing, undefined]) {
    assert.equal(canStartCliSignIn("codex", status), false);
  }
  for (const status of [installed, signedOut, otherLogin, unavailable, missing, undefined]) {
    assert.equal(providerReady("codex", status), false);
  }
  assert.equal(providerReady("gemini", installed), true);
  assert.equal(canStartCliSignIn("gemini", installed), true);
});
