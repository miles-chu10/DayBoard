import assert from "node:assert/strict";
import test from "node:test";

import {
  EARLIER_TURNS_WITHHELD,
  earlierExchange,
  sendableTurns,
  turnMark,
  type MarkedTurn,
} from "./google-free";

const withGoogle = { content: "Board review is at 3", ...turnMark(true) };
const without = { content: "Call the bank", ...turnMark(false) };
const olderVersion: { content: string } & MarkedTurn = { content: "Saved before the mark" };

test("a provider that may get Google data is sent every earlier turn", () => {
  const turns = [withGoogle, without, olderVersion];
  assert.deepEqual(sendableTurns(turns, true), turns);
});

test("a withheld provider is sent only turns asked without Google data", () => {
  assert.deepEqual(sendableTurns([withGoogle, without, olderVersion], false), [without]);
});

test("a follow-up in the menu bar carries the last answer only where it may go", () => {
  const answered = { question: "What's next?", answer: "Board review at 3" };
  assert.match(earlierExchange({ ...answered, ...turnMark(true) }, true, 2_000), /Board review/);
  assert.match(earlierExchange({ ...answered, ...turnMark(false) }, false, 2_000), /Board review/);
  const held = earlierExchange({ ...answered, ...turnMark(true) }, false, 2_000);
  assert.equal(held, `${EARLIER_TURNS_WITHHELD}\n\n`);
  assert.equal(
    earlierExchange({ ...answered, ...turnMark(true) }, true, 5).includes("Board "),
    false,
  );
});

test("a first question, or one that got no answer, carries nothing", () => {
  assert.equal(earlierExchange(null, false, 2_000), "");
  assert.equal(earlierExchange({ question: "What's next?", answer: "" }, false, 2_000), "");
});
