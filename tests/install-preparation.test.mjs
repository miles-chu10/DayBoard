import assert from "node:assert/strict";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const { createInstallPreparation } = await loadTs("main/services/install-preparation.ts");

function fixture(overrides = {}) {
  const calls = [];
  const record = (name) => async () => void calls.push(name);
  const prepare = createInstallPreparation({
    flushNotes: record("flush"),
    drainOperations: record("operations"),
    drainWrites: record("writes"),
    confirmUnfinished: async (error) => {
      calls.push(`ask: ${error.message}`);
      return false;
    },
    resume: () => calls.push("resume"),
    timeoutMs: 20,
    ...overrides,
  });
  return { prepare, calls };
}
const fail = (message) => async () => {
  throw new Error(message);
};

test("an idle app installs without a question", async () => {
  const { prepare, calls } = fixture();
  await prepare();
  assert.deepEqual(calls, ["flush", "operations", "writes"]);
});

test("unfinished work asks once, and installing anyway still saves pending changes", async () => {
  const asked = [];
  const { prepare, calls } = fixture({
    drainOperations: fail("busy"),
    confirmUnfinished: async (error) => {
      asked.push(error.message);
      return true;
    },
  });
  await prepare();
  assert.deepEqual(asked, ["busy"]);
  assert.deepEqual(calls, ["flush", "writes"]);
});

test("keeping DayBoard open stops before pending emails and changes go out", async () => {
  const { prepare, calls } = fixture({ drainOperations: fail("busy") });
  await assert.rejects(prepare(), /busy/);
  assert.deepEqual(calls, ["flush", "ask: busy", "resume"]);
});

test("a note that could not be saved asks, after other work has finished", async () => {
  const { prepare, calls } = fixture({ flushNotes: fail("note not saved") });
  await assert.rejects(prepare(), /note not saved/);
  assert.deepEqual(calls, ["operations", "ask: note not saved", "resume"]);
});

test("an email that could not be sent asks before installing", async () => {
  const { prepare, calls } = fixture({ drainWrites: fail("email not sent") });
  await assert.rejects(prepare(), /email not sent/);
  assert.deepEqual(calls, ["flush", "operations", "ask: email not sent", "resume"]);
});

test("changes that never finish saving ask instead of hanging", async () => {
  const { prepare, calls } = fixture({ drainWrites: () => new Promise(() => {}) });
  await assert.rejects(prepare(), /still saving/);
  assert.deepEqual(calls.slice(-2), ["ask: Changes are still saving.", "resume"]);
});
