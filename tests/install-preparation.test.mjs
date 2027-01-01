import assert from "node:assert/strict";
import { setTimeout as sleep } from "node:timers/promises";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const { createInstallPreparation, MailStillSendingError, NotesNotSavedError } = await loadTs(
  "main/services/install-preparation.ts",
);

/** `answers` are given to the questions in turn; without one left, the answer is Keep Open. */
function fixture({ answers = [], ...overrides } = {}) {
  const calls = [];
  const asked = [];
  const record = (name) => async () => void calls.push(name);
  const prepare = createInstallPreparation({
    flushNotes: record("notes"),
    drainOperations: record("operations"),
    closeGate: () => calls.push("close gate"),
    drainWrites: record("writes"),
    mailProblem: () => undefined,
    confirmUnfinished: async (error) => {
      asked.push(error);
      return answers.shift() ?? false;
    },
    resume: () => calls.push("resume"),
    timeoutMs: 20,
    ...overrides,
  });
  return { prepare, calls, asked };
}
const fail = (error) => async () => {
  throw typeof error === "string" ? new Error(error) : error;
};
const hang = () => new Promise(() => {});

test("an idle app installs without a question", async () => {
  const { prepare, calls, asked } = fixture();
  await prepare();
  assert.deepEqual(asked, []);
  assert.deepEqual(calls, ["notes", "operations", "close gate", "writes"]);
});

test("installing anyway keeps new work out and still saves pending changes", async () => {
  const { prepare, calls, asked } = fixture({ drainOperations: fail("busy"), answers: [true] });
  await prepare();
  assert.deepEqual(
    asked.map((error) => error.message),
    ["busy"],
  );
  assert.deepEqual(calls, ["notes", "close gate", "writes"]);
});

test("work that stays stuck is asked about once", async () => {
  const { prepare, asked } = fixture({
    drainOperations: fail("busy"),
    drainWrites: hang,
    answers: [true],
  });
  await prepare();
  assert.equal(asked.length, 1);
});

test("an unsent email is still asked about after other unfinished work was accepted", async () => {
  const { prepare, calls, asked } = fixture({
    drainOperations: fail("busy"),
    drainWrites: fail("email not sent"),
    answers: [true],
  });
  await assert.rejects(prepare(), /email not sent/);
  assert.equal(asked.length, 2);
  assert.equal(calls.at(-1), "resume");
});

test("an email still being sent gets its own question after other work was accepted", async () => {
  const { prepare, asked } = fixture({
    drainOperations: fail("busy"),
    drainWrites: hang,
    mailProblem: () => new MailStillSendingError(),
    answers: [true],
  });
  await assert.rejects(prepare(), MailStillSendingError);
  assert.equal(asked.length, 2);
  assert.ok(asked[1] instanceof MailStillSendingError);
});

test("an email that failed is still asked about while another change is stuck", async () => {
  const failed = new Error("email not sent");
  let problem;
  const { prepare, asked } = fixture({
    drainOperations: fail("busy"),
    drainWrites: () => {
      problem = failed;
      return hang();
    },
    mailProblem: () => problem,
    answers: [true],
  });
  await assert.rejects(prepare(), /email not sent/);
  assert.equal(asked[1], failed);
});

test("keeping DayBoard open stops before pending emails and changes go out", async () => {
  const { prepare, calls } = fixture({ drainOperations: fail("busy") });
  await assert.rejects(prepare(), /busy/);
  assert.deepEqual(calls, ["notes", "resume"]);
});

test("a note that could not be saved is named in its own question", async () => {
  const { prepare, calls, asked } = fixture({ flushNotes: fail("no reply") });
  await assert.rejects(prepare(), NotesNotSavedError);
  assert.ok(asked[0] instanceof NotesNotSavedError);
  assert.deepEqual(calls, ["resume"]);
});

test("a note save that hangs is named in its own question", async () => {
  const { prepare, asked } = fixture({ flushNotes: hang });
  await assert.rejects(prepare(), NotesNotSavedError);
  assert.equal(asked.length, 1);
});

test("changes that never finish saving ask instead of hanging", async () => {
  const { prepare, calls, asked } = fixture({ drainWrites: hang });
  await assert.rejects(prepare(), /still saving/);
  assert.equal(asked.length, 1);
  assert.equal(calls.at(-1), "resume");
});

test("an install that already failed asks nothing and sends nothing", async () => {
  const controller = new AbortController();
  const { prepare, calls, asked } = fixture({
    drainOperations: async () => {
      controller.abort(new Error("rejected by macOS"));
      await sleep(1);
      throw new Error("cancelled");
    },
  });
  await assert.rejects(prepare(controller.signal), /rejected by macOS/);
  assert.deepEqual(asked, []);
  assert.deepEqual(calls, ["notes", "resume"]);
});
