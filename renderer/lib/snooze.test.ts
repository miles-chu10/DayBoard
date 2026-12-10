import assert from "node:assert/strict";
import test from "node:test";

import { formatSnoozeTime, parseSnoozeText, snoozeOptions } from "./snooze";

function local(year: number, month: number, day: number, hour: number, minute = 0) {
  return new Date(year, month - 1, day, hour, minute);
}

test("a snooze for today only shows the time", () => {
  const until = local(2026, 12, 9, 15);
  assert.equal(
    formatSnoozeTime(until, local(2026, 12, 9, 10)),
    until.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" }),
  );
});

test("snoozes a week apart on the same weekday show distinct dates", () => {
  const now = local(2026, 12, 9, 10);
  const first = local(2026, 12, 11, 15);
  const second = local(2026, 12, 18, 15);
  const expectedDate = (until: Date) =>
    until.toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
    });
  const labels = [formatSnoozeTime(first, now), formatSnoozeTime(second, now)];
  assert.deepEqual(labels, [expectedDate(first), expectedDate(second)]);
  assert.notEqual(labels[0], labels[1]);
});

test("a snooze just across the year boundary shows the year", () => {
  const until = local(2027, 1, 1, 15);
  assert.equal(
    formatSnoozeTime(until, local(2026, 12, 31, 10)),
    until.toLocaleString([], {
      weekday: "short",
      month: "short",
      day: "numeric",
      year: "numeric",
      hour: "numeric",
      minute: "2-digit",
    }),
  );
});

const summary = (now: Date) =>
  snoozeOptions(now).map(({ label, until }) => [
    label,
    `${until.getMonth() + 1}/${until.getDate()} ${until.getHours()}:${String(until.getMinutes()).padStart(2, "0")}`,
  ]);

test("a weekday morning offers later today, tomorrow, the weekend and next week", () => {
  // Wednesday, November 4, 2026, 9:20 AM.
  assert.deepEqual(summary(local(2026, 11, 4, 9, 20)), [
    ["Later today", "11/4 13:00"],
    ["Tomorrow", "11/5 8:00"],
    ["This weekend", "11/7 9:00"],
    ["Next week", "11/9 8:00"],
  ]);
});

test("an exact hour stays on the hour", () => {
  assert.deepEqual(summary(local(2026, 11, 4, 9))[0], ["Later today", "11/4 12:00"]);
});

test("late evenings drop 'later today'", () => {
  const labels = summary(local(2026, 11, 4, 19)).map(([label]) => label);
  assert.deepEqual(labels, ["Tomorrow", "This weekend", "Next week"]);
});

test("on a Saturday the weekend choice is next weekend", () => {
  assert.deepEqual(summary(local(2026, 11, 7, 10)), [
    ["Later today", "11/7 13:00"],
    ["Tomorrow", "11/8 8:00"],
    ["Next weekend", "11/14 9:00"],
    ["Next week", "11/9 8:00"],
  ]);
});

test("on a Sunday tomorrow is Monday, so it isn't offered twice", () => {
  const options = summary(local(2026, 11, 8, 20));
  assert.deepEqual(options, [
    ["Tomorrow", "11/9 8:00"],
    ["Next weekend", "11/14 9:00"],
  ]);
});

// Wednesday, November 4, 2026, 9:20 AM.
const WED = local(2026, 11, 4, 9, 20);
const read = (text: string, now = WED) => {
  const until = parseSnoozeText(text, now);
  return until
    ? `${until.getFullYear()}-${until.getMonth() + 1}-${until.getDate()} ${until.getHours()}:${String(until.getMinutes()).padStart(2, "0")}`
    : null;
};

test("typed snoozes: relative amounts", () => {
  assert.equal(read("in 2 hours"), "2026-11-4 11:20");
  assert.equal(read("in an hour"), "2026-11-4 10:20");
  assert.equal(read("in 30m"), "2026-11-4 9:50");
  assert.equal(read("In 3 days"), "2026-11-7 9:20");
  assert.equal(read("in 1 week"), "2026-11-11 9:20");
  assert.equal(read("in 0 hours"), null);
});

test("typed snoozes: decimal hours keep their fractional amount", () => {
  for (const [text, expected] of [
    ["in .5 hours", "2026-11-4 9:50"],
    ["in .5h", "2026-11-4 9:50"],
    ["in 0.5 hours", "2026-11-4 9:50"],
    ["in 1.5 hours", "2026-11-4 10:50"],
    ["in 2.25 hrs", "2026-11-4 11:35"],
  ])
    assert.equal(read(text), expected, text);
});

test("typed snoozes: malformed or unsupported numbers are not rewritten", () => {
  for (const text of [
    "in ,5 hours",
    "in ..5 hours",
    "in 1..5 hours",
    "in 1,5 hours",
    "in 1/2 hours",
    "in 5. hours",
    "in -.5 hours",
    "in 1e3 hours",
    "in 0.0 hours",
    "in 999999999999999 hours",
    "tomorrow .5",
    "tomorrow ,5",
    ".5pm",
  ])
    assert.equal(read(text), null, text);
});

test("typed snoozes: days and parts of the day", () => {
  assert.equal(read("tomorrow"), "2026-11-5 8:00");
  assert.equal(read("tomorrow 3pm"), "2026-11-5 15:00");
  assert.equal(read("Tomorrow at 3:30 PM"), "2026-11-5 15:30");
  assert.equal(read("tomorrow evening"), "2026-11-5 18:00");
  assert.equal(read("tomorrow morning 9"), "2026-11-5 9:00");
  assert.equal(read("tonight"), "2026-11-4 20:00");
  assert.equal(read("tonight 9"), "2026-11-4 21:00");
  assert.equal(read("this afternoon"), "2026-11-4 14:00");
  assert.equal(read("today 5pm"), "2026-11-4 17:00");
  assert.equal(read("next week"), "2026-11-9 8:00");
  assert.equal(read("weekend"), "2026-11-7 8:00");
});

test("typed snoozes: 'this' keeps a part of the day on today", () => {
  assert.equal(read("this afternoon", local(2026, 11, 4, 15)), null);
  assert.equal(read("this afternoon", local(2026, 11, 4, 14)), null);
  assert.equal(read("this morning"), null);
  assert.equal(read("this noon", local(2026, 11, 4, 12)), null);
  assert.equal(read("this evening", local(2026, 11, 4, 18)), null);
  assert.equal(read("this afternoon 3", local(2026, 11, 4, 16)), null);
  assert.equal(read("this afternoon", local(2026, 11, 4, 13, 59)), "2026-11-4 14:00");
  assert.equal(read("this morning 10"), "2026-11-4 10:00");
  assert.equal(read("this afternoon 3", local(2026, 11, 4, 14, 30)), "2026-11-4 15:00");
});

test("typed snoozes: a part of the day decides AM or PM for an hour without one", () => {
  assert.equal(read("tomorrow morning 7"), "2026-11-5 7:00");
  assert.equal(read("tomorrow morning 7:30"), "2026-11-5 7:30");
  assert.equal(read("fri morning 6"), "2026-11-6 6:00");
  assert.equal(read("morning 7"), "2026-11-5 7:00");
  assert.equal(read("tomorrow afternoon 3"), "2026-11-5 15:00");
  assert.equal(read("tomorrow evening 7"), "2026-11-5 19:00");
  assert.equal(read("tonight 7"), "2026-11-4 19:00");
  assert.equal(read("tomorrow 7"), "2026-11-5 19:00");
  assert.equal(read("tomorrow morning 7pm"), "2026-11-5 19:00");
  assert.equal(read("tomorrow evening 7am"), "2026-11-5 7:00");
});

test("typed snoozes: weekdays roll forward a week when it's that day", () => {
  assert.equal(read("fri"), "2026-11-6 8:00");
  assert.equal(read("Friday, 3"), "2026-11-6 15:00");
  assert.equal(read("next friday at 10am"), "2026-11-6 10:00");
  assert.equal(read("wed"), "2026-11-11 8:00");
  assert.equal(read("mon 14:00"), "2026-11-9 14:00");
});

test("typed snoozes: dates roll into next year once passed", () => {
  assert.equal(read("Dec 12, 9am"), "2026-12-12 9:00");
  assert.equal(read("12/24, 3pm"), "2026-12-24 15:00");
  assert.equal(read("dec 12"), "2026-12-12 8:00");
  assert.equal(read("December 12th 9am"), "2026-12-12 9:00");
  assert.equal(read("12 dec 4pm"), "2026-12-12 16:00");
  assert.equal(read("12/24"), "2026-12-24 8:00");
  assert.equal(read("jan 3"), "2027-1-3 8:00");
  assert.equal(read("nov 4 5pm"), "2026-11-4 17:00");
  assert.equal(read("feb 30"), null);
});

test("typed snoozes: a bare time is today, or tomorrow once it has passed", () => {
  assert.equal(read("3pm"), "2026-11-4 15:00");
  assert.equal(read("noon"), "2026-11-4 12:00");
  assert.equal(read("9am"), "2026-11-5 9:00");
  assert.equal(read("8"), "2026-11-5 8:00");
  assert.equal(read("17:45"), "2026-11-4 17:45");
  assert.equal(read("morning"), "2026-11-5 8:00");
  assert.equal(read("afternoon", local(2026, 11, 4, 15)), "2026-11-5 14:00");
  assert.equal(read("evening", local(2026, 11, 4, 19)), "2026-11-5 18:00");
});

test("typed snoozes: anything it can't fully read, or a past time, is null", () => {
  for (const text of ["", "  ", "soon", "today", "fri blah", "13pm", "3:75", "in a while"])
    assert.equal(read(text), null, text);
  assert.equal(read("today 9am"), null);
});
