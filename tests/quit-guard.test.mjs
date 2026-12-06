import assert from "node:assert/strict";
import { URL } from "node:url";
import { Buffer } from "node:buffer";
import test from "node:test";
import { build } from "esbuild";
import { loadTs } from "./helpers/load-ts.mjs";

const bundled = await build({
  entryPoints: [new URL("../main/services/quit-guard.ts", import.meta.url).pathname],
  bundle: true,
  platform: "node",
  format: "esm",
  write: false,
});
const { createSaveQuitGuard } = await import(
  `data:text/javascript;base64,${Buffer.from(bundled.outputFiles[0].text).toString("base64")}`
);
const { createOutbox } = await loadTs("main/services/mail-outbox.ts");

test("normal quit waits for saved state and ignores duplicate quit requests", async () => {
  let finish;
  let prevented = 0;
  let resumed = 0;
  const saved = new Promise((resolve) => {
    finish = resolve;
  });
  const guard = createSaveQuitGuard({
    drain: () => saved,
    confirmUnfinished: () => assert.fail("completed saves must not show a warning"),
    resumeQuit: () => {
      resumed += 1;
    },
  });
  const event = {
    preventDefault() {
      prevented += 1;
    },
  };
  const first = guard(event);
  await guard(event);
  assert.equal(resumed, 0);
  finish();
  await first;
  assert.equal(resumed, 1);
  await guard(event);
  assert.equal(prevented, 2);
  assert.equal(resumed, 1);
});

test("unfinished saves keep the app open unless the user chooses to quit", async () => {
  let resumed = 0;
  let warnings = 0;
  let resumedOperations = 0;
  const guard = createSaveQuitGuard({
    drain: () => new Promise(() => {}),
    confirmUnfinished: async (error) => {
      assert.match(error.message, /still saving/);
      return ++warnings === 2;
    },
    resumeQuit: () => {
      resumed += 1;
    },
    onCancelled: () => {
      resumedOperations += 1;
    },
    timeoutMs: 5,
  });
  await guard({ preventDefault() {} });
  assert.equal(resumed, 0);
  assert.equal(resumedOperations, 1);
  await guard({ preventDefault() {} });
  assert.equal(warnings, 2);
  assert.equal(resumed, 1);
  assert.equal(resumedOperations, 1);
});

test("a prepared update owns its quit; a failed preparation uses the normal save guard", async () => {
  let phase = "downloaded";
  let prevented = 0;
  let drains = 0;
  let resumed = 0;
  const guard = createSaveQuitGuard({
    isUpdateInstallReady: () => phase === "installing",
    drain: async () => {
      drains += 1;
    },
    confirmUnfinished: () => assert.fail("completed saves must not warn"),
    resumeQuit: () => {
      resumed += 1;
    },
  });
  const event = {
    preventDefault() {
      prevented += 1;
    },
  };
  phase = "installing";
  await guard(event);
  assert.equal(prevented, 0);
  assert.equal(drains, 0);
  assert.equal(resumed, 0);
  phase = "error";
  await guard(event);
  assert.equal(prevented, 1);
  assert.equal(drains, 1);
  assert.equal(resumed, 1);
});

test("cancelling the held-mail confirmation never starts the drain", async () => {
  let drains = 0;
  let quits = 0;
  const guard = createSaveQuitGuard({
    confirmBeforeDrain: async () => false,
    drain: async () => {
      drains++;
    },
    confirmUnfinished: async () => true,
    resumeQuit: () => {
      quits++;
    },
  });
  await guard({ preventDefault() {} });
  assert.equal(drains, 0);
  assert.equal(quits, 0);
});

test("confirmed held mail sends before quitting despite a failed Notes flush", async () => {
  const failure = new Error("A note could not be saved.");
  const steps = [];
  const outbox = createOutbox({
    send: async (message) => void steps.push(message),
    onResult: () => {},
  });
  const ticket = outbox.queue("mail sent", 30_000);
  try {
    const guard = createSaveQuitGuard({
      confirmBeforeDrain: async () => {
        assert.equal(outbox.held(), 1);
        steps.push("Send and Quit");
        return true;
      },
      flushBeforeDrain: async () => {
        steps.push("Notes flush");
        throw failure;
      },
      drain: async () => {
        await outbox.drain();
        steps.push("other saves drained");
      },
      confirmUnfinished: async (error) => {
        assert.equal(error, failure);
        steps.push("Quit Without Waiting");
        return true;
      },
      resumeQuit: () => steps.push("quit"),
    });
    await guard({ preventDefault() {} });
    assert.deepEqual(steps, [
      "Send and Quit",
      "Notes flush",
      "mail sent",
      "other saves drained",
      "Quit Without Waiting",
      "quit",
    ]);
    assert.equal(outbox.held(), 0);
  } finally {
    outbox.cancel(ticket.id);
  }
});

test("a failed drain tells the confirmation what went wrong", async () => {
  const failure = new Error("An email couldn't be sent: offline");
  let seen;
  let resumed = 0;
  const guard = createSaveQuitGuard({
    drain: async () => {
      throw failure;
    },
    confirmUnfinished: async (error) => {
      seen = error;
      return false;
    },
    resumeQuit: () => {
      resumed += 1;
    },
  });
  await guard({ preventDefault() {} });
  assert.equal(seen, failure);
  assert.equal(resumed, 0);
});
