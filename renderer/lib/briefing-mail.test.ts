import assert from "node:assert/strict";
import test from "node:test";

import type { MailItem } from "@main/shared-types";

import { briefingMailIds, loadBriefingMail } from "./briefing-mail";
import type { TriageCategory, TriageMap } from "./triage-types";

function mail(id: string, unread: boolean): MailItem {
  return {
    id,
    threadId: id,
    from: "Sender",
    fromEmail: "sender@example.com",
    subject: id,
    snippet: "",
    date: "2026-12-31T09:00:00-08:00",
    unread,
  };
}

const triage = (entries: Record<string, TriageCategory>): TriageMap =>
  Object.fromEntries(
    Object.entries(entries).map(([id, category]) => [id, { category, reason: "", task: "" }]),
  );

test("the briefing reads emails that need a reply first, then unread ones, and skips the rest", () => {
  const messages = [
    mail("unread-new", true),
    mail("read-fyi", false),
    mail("unread-ignored", true),
    mail("read-needs-reply", false),
    mail("unread-fyi", true),
  ];
  assert.deepEqual(
    briefingMailIds(
      messages,
      triage({
        "read-fyi": "fyi",
        "unread-ignored": "ignore",
        "read-needs-reply": "needs-reply",
        "unread-fyi": "fyi",
      }),
    ),
    ["read-needs-reply", "unread-new", "unread-fyi"],
  );
});

test("the briefing reads at most five emails, from the latest fifteen only", () => {
  const unread = Array.from({ length: 20 }, (_, index) => mail(`m${index}`, true));
  assert.deepEqual(briefingMailIds(unread, {}), ["m0", "m1", "m2", "m3", "m4"]);
  const read = Array.from({ length: 15 }, (_, index) => mail(`r${index}`, false));
  assert.deepEqual(briefingMailIds([...read, mail("late", true)], {}), []);
});

test("an email that can't be read is left out and the others still arrive", async () => {
  const text = await loadBriefingMail(["a", "b", "empty"], async (id) => {
    if (id === "a") throw new Error("That email is no longer in Gmail.");
    return id === "b" ? "Full text of b" : "  ";
  });
  assert.deepEqual(text, { b: "Full text of b" });
});

test("a slow mailbox doesn't hold the briefing: what has arrived is used", async () => {
  const asked: string[] = [];
  const text = await loadBriefingMail(
    ["fast", "never", "unasked"],
    (id) => {
      asked.push(id);
      return id === "fast" ? Promise.resolve("Here") : new Promise(() => {});
    },
    undefined,
    20,
  );
  assert.deepEqual(text, { fast: "Here" });
  assert.deepEqual(asked, ["fast", "never"]);
});

test("stopping the briefing leaves no further email reads in Gmail's queue", async () => {
  const stop = new AbortController();
  const asked: string[] = [];
  await loadBriefingMail(
    ["a", "b", "c"],
    (id) => {
      asked.push(id);
      stop.abort();
      return new Promise(() => {});
    },
    stop.signal,
  );
  assert.deepEqual(asked, ["a"]);
});
