import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const { createWriteDrain } = await loadTs("main/services/write-drain.ts");
const { createOutbox } = await loadTs("main/services/mail-outbox.ts");
const { createSaveQuitGuard } = await loadTs("main/services/quit-guard.ts");

/** The real outbox; each email settles when the test says so. */
function fixture({ saves = [] } = {}) {
  const sending = new Map();
  const outbox = createOutbox({
    send: (name) =>
      new Promise((resolve, reject) => {
        sending.set(name, { resolve, reject: () => reject(new Error(`${name} rejected`)) });
      }),
    onResult: () => {},
  });
  const writes = createWriteDrain({
    drainMail: outbox.drain,
    mailFailureCount: outbox.failureCount,
    mailFailureSince: outbox.failureSince,
    hasUnsentMail: () => outbox.unsent() > 0,
    saves,
  });
  const fail = async (name) => {
    sending.get(name).reject();
    await settle();
  };
  const succeed = async (name) => {
    sending.get(name).resolve();
    await settle();
  };
  return { outbox, writes, fail, succeed };
}

test("an email that fails between the request and the drain is reported", async () => {
  const { outbox, writes, fail } = fixture();
  outbox.queue("before", 0);
  outbox.queue("during", 0);
  await fail("before");
  writes.begin();
  await fail("during");
  await assert.rejects(writes.drain(), (error) => {
    assert.deepEqual(error.failures, ["during rejected"]);
    return true;
  });
  // Asking again later starts over: that draft was open to see.
  writes.begin();
  await writes.drain();
});

test("a failed email is known while another is still sending", async () => {
  const { outbox, writes, fail } = fixture();
  writes.begin();
  outbox.queue("stuck", 60_000);
  outbox.queue("failing", 60_000);
  void writes.drain();
  assert.equal(writes.mailProblem().name, "MailStillSendingError");
  await fail("failing");
  assert.deepEqual(writes.mailProblem().failures, ["failing rejected"]);
});

test("an old drain that finishes late doesn't bring back a failure already asked about", async () => {
  const { outbox, writes, fail, succeed } = fixture();
  outbox.queue("first", 0);
  outbox.queue("second", 0);
  writes.begin();
  const old = assert.rejects(writes.drain(), /first rejected/);
  await fail("first");
  writes.begin();
  const again = writes.drain();
  await succeed("second");
  await old;
  await again;
  assert.equal(writes.mailProblem(), undefined);
});

test("a save that fails doesn't stop the ones after it", async () => {
  const ran = [];
  const save = (name, error) => async () => {
    ran.push(name);
    if (error) throw new Error(error);
  };
  const { writes } = fixture({
    saves: [save("first", "disk full"), save("second", "later problem"), save("third")],
  });
  writes.begin();
  await assert.rejects(writes.drain(), /disk full/);
  assert.deepEqual(ran, ["first", "second", "third"]);
});

test("a save that fails doesn't hide a failed email", async () => {
  const save = async () => {
    throw new Error("disk full");
  };
  const { outbox, writes, fail } = fixture({ saves: [save] });
  writes.begin();
  await assert.rejects(writes.drain(), /disk full/);
  outbox.queue("failing", 60_000);
  const drained = assert.rejects(writes.drain(), /failing rejected/);
  await fail("failing");
  await drained;
});

test("quitting asks about an email that fails while Notes are saving", async () => {
  const { outbox, writes, fail } = fixture();
  outbox.queue("sending", 0);
  const asked = [];
  let resumed = 0;
  const guard = createSaveQuitGuard({
    confirmBeforeDrain: async () => {
      writes.begin();
      return true;
    },
    flushBeforeDrain: () => fail("sending"),
    drain: writes.drain,
    confirmUnfinished: async (error) => {
      asked.push(error.message);
      return false;
    },
    resumeQuit: () => (resumed += 1),
  });
  await guard({ preventDefault() {} });
  assert.deepEqual(asked, ["An email couldn't be sent: sending rejected"]);
  assert.equal(resumed, 0);
});
