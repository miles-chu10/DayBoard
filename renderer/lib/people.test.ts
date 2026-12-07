import assert from "node:assert/strict";
import test from "node:test";
import type { CalendarEventItem, MailItem } from "@main/shared-types";

import { createPersonCardVisibility, emailOf, nameFromEmail, summarizePerson } from "./people";
import type { Todo } from "./todos";

const NOW = new Date(2026, 11, 6, 12, 0);

function event(id: string, start: string, end: string, attendees: string[]): CalendarEventItem {
  return {
    id,
    title: id,
    start,
    end,
    allDay: start.length === 10,
    location: null,
    description: null,
    htmlLink: null,
    meetLink: null,
    calendarId: "c",
    calendarName: "Work",
    calendarColor: null,
    attendees,
  } as CalendarEventItem;
}

function mail(id: string, threadId: string, date: string): MailItem {
  return {
    id,
    threadId,
    from: "Priya Shah",
    fromEmail: "priya@example.com",
    subject: id,
    snippet: "",
    date,
    unread: false,
  };
}

function todo(title: string, completed = false, notes: string | null = null): Todo {
  return {
    key: title,
    source: "tasks",
    title,
    notes,
    dueDate: null,
    dueTime: null,
    listTitle: "Inbox",
    completed,
    completedAt: null,
  };
}

const local = (d: number, h: number) => new Date(2026, 11, d, h).toISOString();

test("explicit People card changes cancel a pending hover open", ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const changes: boolean[] = [];
  const visibility = createPersonCardVisibility((open) => changes.push(open));
  visibility.enter(false);
  mock.timers.tick(50);
  visibility.change(true);
  visibility.change(false);
  mock.timers.tick(400);
  assert.deepEqual(changes, [true, false]);
});

test("entering the open card cancels its pending hover close", ({ mock }) => {
  mock.timers.enable({ apis: ["setTimeout"] });
  const changes: boolean[] = [];
  const visibility = createPersonCardVisibility((open) => changes.push(open));
  visibility.enter(false);
  mock.timers.tick(400);
  visibility.leave();
  mock.timers.tick(100);
  visibility.enter(true);
  mock.timers.tick(200);
  assert.deepEqual(changes, [true]);
  visibility.leave();
  mock.timers.tick(200);
  assert.deepEqual(changes, [true, false]);
});

test("emailOf reads a bare or named address and lower-cases it", () => {
  assert.equal(emailOf("Priya Shah <Priya@Example.com>"), "priya@example.com");
  assert.equal(emailOf("sam@example.com"), "sam@example.com");
  assert.equal(emailOf("no address"), null);
});

test("nameFromEmail turns the local part into a name", () => {
  assert.equal(nameFromEmail("priya.shah@example.com"), "Priya Shah");
  assert.equal(nameFromEmail("sam@example.com"), "Sam");
});

test("last and next meeting come from events this person attends", () => {
  const events = [
    event("old", local(1, 9), local(1, 10), ["priya@example.com"]),
    event("recent", local(4, 9), local(4, 10), ["Priya@example.com", "sam@example.com"]),
    event("now", local(6, 11), local(6, 13), ["priya@example.com"]),
    event("later", local(9, 9), local(9, 10), ["priya@example.com"]),
    event("other", local(5, 9), local(5, 10), ["sam@example.com"]),
    event("recent", local(4, 9), local(4, 10), ["priya@example.com"]),
  ];
  const summary = summarizePerson({
    email: "priya@example.com",
    name: null,
    now: NOW,
    events,
    mail: [],
    todos: [],
  });
  assert.equal(summary.lastMeeting?.id, "recent");
  // A meeting under way counts as the next one, not the last.
  assert.equal(summary.nextMeeting?.id, "now");
  assert.equal(summary.meetingCount, 4);
});

test("an all-day event ends at the start of its exclusive end date", () => {
  const events = [event("offsite", "2026-12-06", "2026-12-07", ["priya@example.com"])];
  const summary = summarizePerson({
    email: "priya@example.com",
    name: null,
    now: NOW,
    events,
    mail: [],
    todos: [],
  });
  assert.equal(summary.nextMeeting?.id, "offsite");
  assert.equal(summary.lastMeeting, null);
});

test("threads are newest first, one per thread, at most three", () => {
  const messages = [
    mail("a1", "a", "2026-12-01T10:00:00Z"),
    mail("b1", "b", "2026-12-05T10:00:00Z"),
    mail("a2", "a", "2026-12-04T10:00:00Z"),
    mail("c1", "c", "2026-12-03T10:00:00Z"),
    mail("d1", "d", "2026-11-20T10:00:00Z"),
  ];
  const summary = summarizePerson({
    email: "priya@example.com",
    name: null,
    now: NOW,
    events: [],
    mail: messages,
    todos: [],
  });
  assert.deepEqual(
    summary.threads.map((m) => m.id),
    ["b1", "a2", "c1"],
  );
});

test("open to-dos match the full name or address, never a lone first name", () => {
  const todos = [
    todo("Send Priya Shah the deck"),
    todo("Call priya about lunch"),
    todo("Reply to priya@example.com", false),
    todo("Thank Priya Shah", true),
    todo("Budget", false, "ask Priya Shah first"),
    todo("Review Priya Shahrazad notes"),
  ];
  const named = summarizePerson({
    email: "priya@example.com",
    name: "Priya Shah",
    now: NOW,
    events: [],
    mail: [],
    todos,
  });
  assert.deepEqual(
    named.todos.map((t) => t.title),
    ["Send Priya Shah the deck", "Reply to priya@example.com", "Budget"],
  );
  const firstOnly = summarizePerson({
    email: "priya@example.com",
    name: "Priya",
    now: NOW,
    events: [],
    mail: [],
    todos,
  });
  assert.deepEqual(
    firstOnly.todos.map((t) => t.title),
    ["Reply to priya@example.com"],
  );
});

test("to-do email matches use whole addresses, including next to punctuation", () => {
  const cases = [
    [todo("Email joann@example.com"), false],
    [todo("Email ann@example.com.org"), false],
    [todo("Email ann@example.company"), false],
    [todo("Email team+ann@example.com"), false],
    [todo("Email ann@example.com"), true],
    [todo("CC <ANN@EXAMPLE.COM>,"), true],
    [todo("Follow up", false, "(ann@example.com)"), true],
    [todo("Email ann@example.com."), true],
  ] as const;
  for (const [item, matches] of cases) {
    const { todos } = summarizePerson({
      email: "ann@example.com",
      name: null,
      now: NOW,
      events: [],
      mail: [],
      todos: [item],
    });
    assert.deepEqual(todos, matches ? [item] : [], item.title);
  }
});
