import assert from "node:assert/strict";
import test from "node:test";

import type { CalendarEventItem, SourceResult, TaskItem } from "@main/shared-types";

import {
  agendaDaySections,
  buildAgenda,
  findRelatedTodos,
  findTimedTwin,
  getAvailableSlots,
  searchAgendaTodos,
} from "./agenda";
import {
  agendaSpanDays,
  previousAgendaSpanStart,
  validateAgendaSearch,
  type AgendaSpan,
} from "./agenda-search";
import { groupByDay, monthGridDays } from "./day-items";
import { toISODate } from "./dates";
import { buildTodos, type Todo } from "./todos";
import {
  calendarEventKey,
  identifyCalendarEvents,
  selectedCalendarEvent,
} from "./calendar-identity";

const now = new Date("2026-09-22T10:07:00");

test("event selection distinguishes duplicate entries and remains stable when searching", () => {
  const events = identifyCalendarEvents([
    event({ title: "First appointment" }),
    event({ title: "Second appointment" }),
    event({
      id: "all-day",
      title: "First holiday",
      allDay: true,
      start: "2026-09-22",
      end: "2026-09-23",
    }),
    event({
      id: "all-day",
      title: "Second holiday",
      allDay: true,
      start: "2026-09-22",
      end: "2026-09-23",
    }),
  ]);
  const keys = events.map(calendarEventKey);
  assert.equal(new Set(keys).size, 4);
  assert.equal(selectedCalendarEvent(events, keys[1])?.title, "Second appointment");
  assert.equal(selectedCalendarEvent(events, keys[3])?.title, "Second holiday");
  assert.equal(selectedCalendarEvent(events, "event:primary:event-1"), undefined);
  const filtered = buildAgenda({
    events,
    todos: [],
    startDate: "2026-09-22",
    days: 1,
    now,
    search: "Second",
  });
  assert.equal(filtered.days[0].timed[0].key, keys[1]);
  assert.equal(calendarEventKey(filtered.days[0].allDay[0]), keys[3]);
});

test("event identity qualifies provider IDs and safely handles legacy selections", () => {
  const events = identifyCalendarEvents([
    event({ calendarId: "one:two", id: "three" }),
    event({ calendarId: "one", id: "two:three" }),
    event({ id: "distinct", title: "Unique legacy event" }),
  ]);
  assert.notEqual(calendarEventKey(events[0]), calendarEventKey(events[1]));
  assert.equal(
    selectedCalendarEvent(events, "event:primary:distinct")?.title,
    "Unique legacy event",
  );
  assert.equal(selectedCalendarEvent(events, "missing"), undefined);
});

test("Agenda route spans include saved relative ranges and retain the week alias", () => {
  assert.equal(agendaSpanDays("today", "2026-09-22"), 1);
  assert.equal(agendaSpanDays("today-tomorrow", "2026-09-22"), 2);
  assert.equal(agendaSpanDays("next-3-days", "2026-09-22"), 3);
  assert.equal(agendaSpanDays("week", "2026-09-22"), 7);
  assert.equal(agendaSpanDays("this-week", "2026-09-23"), 5);
  assert.equal(agendaSpanDays("this-week", "2026-09-27"), 1);
  assert.equal(agendaSpanDays("this-month", "2026-02-27"), 2);
  assert.equal(validateAgendaSearch({ span: "next-14-days" }).span, "next-14-days");
  assert.equal(validateAgendaSearch({ span: "week" }).span, "week");
  assert.equal(validateAgendaSearch({ span: "forever" }).span, undefined);
});

const previousSpanCases: [AgendaSpan, string, string, number][] = [
  ["this-week", "2026-12-05", "2026-11-23", 7],
  ["this-week", "2026-12-06", "2026-11-23", 7],
  ["this-week", "2026-12-07", "2026-11-30", 7],
  ["this-month", "2026-12-05", "2026-11-01", 30],
  ["this-month", "2027-01-15", "2026-12-01", 31],
  ["this-month", "2026-03-31", "2026-02-01", 28],
  ["this-month", "2024-03-31", "2024-02-01", 29],
  ["today", "2026-12-05", "2026-12-04", 1],
  ["today-tomorrow", "2026-12-05", "2026-12-03", 2],
  ["next-3-days", "2026-12-05", "2026-12-02", 3],
  ["week", "2026-12-05", "2026-11-28", 7],
  ["next-7-days", "2026-12-05", "2026-11-28", 7],
  ["next-14-days", "2026-12-05", "2026-11-21", 14],
];

for (const [span, date, expectedStart, expectedDays] of previousSpanCases) {
  test(`Previous in ${span} from ${date} starts on ${expectedStart}`, () => {
    const start = previousAgendaSpanStart(span, date);
    assert.equal(start, expectedStart);
    assert.equal(agendaSpanDays(span, start), expectedDays);
  });
}

function event(overrides: Partial<CalendarEventItem> = {}): CalendarEventItem {
  return {
    id: "event-1",
    title: "Design review",
    start: "2026-09-22T09:00:00",
    end: "2026-09-22T10:00:00",
    allDay: false,
    location: null,
    description: null,
    htmlLink: null,
    meetLink: null,
    calendarId: "primary",
    calendarName: "Primary",
    calendarColor: null,
    attendees: [],
    ...overrides,
  };
}

function todo(overrides: Partial<Todo> = {}): Todo {
  return {
    key: "task-1",
    source: "tasks",
    title: "Draft launch brief",
    notes: null,
    dueDate: "2026-09-22",
    dueTime: null,
    listTitle: "Work",
    completed: false,
    completedAt: null,
    ...overrides,
  };
}

test("buildAgenda can place open overdue to-dos on their original days", () => {
  const anytime = todo({ key: "anytime", dueDate: "2026-09-20" });
  const timed = todo({
    key: "timed",
    source: "reminders",
    dueDate: "2026-09-21",
    dueTime: "09:30",
  });
  const outside = todo({ key: "outside", dueDate: "2026-09-19" });
  const today = todo({ key: "today" });
  const eventBefore = event({
    start: "2026-09-21T09:00:00",
    end: "2026-09-21T10:00:00",
  });
  const agenda = buildAgenda({
    events: [eventBefore],
    todos: [
      anytime,
      timed,
      outside,
      today,
      todo({ key: "done", dueDate: "2026-09-20", completed: true }),
      todo({ key: "undated", dueDate: null }),
    ],
    startDate: "2026-09-20",
    days: 3,
    now,
    includeOverdueInDays: true,
  });

  assert.deepEqual(
    agenda.days.map((day) => day.anytime),
    [[anytime], [], [today]],
  );
  assert.deepEqual(
    agenda.days.map((day) => day.timed.map((entry) => entry.kind)),
    [[], ["event", "todo"], []],
  );
  assert.deepEqual(agenda.overdue, [outside, anytime, timed]);
});

test("buildAgenda preserves duplicate provider ids and spans overnight timed events", () => {
  const agenda = buildAgenda({
    events: [
      event({
        id: "duplicate",
        title: "First copy",
        start: "2026-09-22T23:00:00",
        end: "2026-09-23T01:00:00",
      }),
      event({
        id: "duplicate",
        title: "Second copy",
        start: "2026-09-22T23:00:00",
        end: "2026-09-23T01:00:00",
      }),
      event({
        id: "holiday",
        title: "Holiday",
        allDay: true,
        start: "2026-09-22",
        end: "2026-09-24",
      }),
    ],
    todos: [],
    startDate: "2026-09-22",
    days: 2,
    now,
  });

  assert.equal(agenda.days[0].allDay.length, 1);
  assert.equal(agenda.days[1].allDay.length, 1);
  assert.equal(agenda.days[0].timed.length, 2);
  assert.equal(agenda.days[1].timed.length, 2);
  assert.notEqual(agenda.days[0].timed[0].key, agenda.days[0].timed[1].key);
});

test("buildAgenda uses an exclusive all-day end and separates overdue, undated, and timed reminders", () => {
  const agenda = buildAgenda({
    events: [event({ allDay: true, start: "2026-09-22", end: "2026-09-23" })],
    todos: [
      todo({ key: "old", dueDate: "2026-09-21" }),
      todo({ key: "no-date", dueDate: null }),
      todo({ key: "reminder", source: "reminders", dueDate: "2026-09-22", dueTime: "08:30" }),
      todo({ key: "done", completed: true }),
    ],
    startDate: "2026-09-22",
    days: 2,
    now,
    sources: { tasks: false, reminders: true },
  });

  assert.deepEqual(agenda.overdue, []);
  assert.deepEqual(agenda.undated, []);
  assert.equal(agenda.days[0].allDay.length, 1);
  assert.equal(agenda.days[1].allDay.length, 0);
  assert.deepEqual(
    agenda.days[0].timed.map((entry) => entry.kind),
    ["todo"],
  );
  assert.equal(
    agenda.days[0].timed[0].kind === "todo" && agenda.days[0].timed[0].todo.key,
    "reminder",
  );
});

test("buildAgenda keeps an earlier timed deadline visible today and applies normalized search", () => {
  const agenda = buildAgenda({
    events: [
      event({ title: "Café planning", start: "2026-09-22T14:00:00", end: "2026-09-22T15:00:00" }),
    ],
    todos: [todo({ key: "deadline", title: "Café launch", dueTime: "09:00" })],
    startDate: "2026-09-22",
    days: 1,
    now,
    search: "cafe",
  });

  assert.equal(agenda.days[0].timed.length, 2);
  assert.equal(agenda.days[0].timed.find((entry) => entry.kind === "todo")?.kind, "todo");
});

test("Agenda search finds open, visible tasks with or without accents, regardless of due date", () => {
  const todos = [
    todo({ key: "title", title: "Café supplies", notes: "Pick up Monday", dueDate: "2026-11-01" }),
    todo({ key: "notes", notes: "Visit the café", dueDate: null }),
    todo({ key: "list", listTitle: "Cafe errands" }),
    todo({ key: "completed", title: "Café receipts", completed: true }),
    todo({ key: "hidden", title: "Café reservation", source: "reminders" }),
    todo({ key: "unrelated" }),
  ];

  for (const query of ["cafe", " CAFÉ "]) {
    assert.deepEqual(
      searchAgendaTodos(todos, query, { reminders: false }).map((match) => match.key),
      ["title", "notes", "list"],
      query,
    );
  }
  assert.deepEqual(
    searchAgendaTodos(todos, "supplies pick").map((match) => match.key),
    ["title"],
  );
});

test("Agenda search handles dotted and dotless I under the Turkish locale", ({ mock }) => {
  const toLocaleLowerCase = String.prototype.toLocaleLowerCase;
  mock.method(String.prototype, "toLocaleLowerCase", function (this: string) {
    return toLocaleLowerCase.call(this, "tr");
  });
  const task = todo({ title: "İstanbul uçuşu" });
  assert.deepEqual(searchAgendaTodos([task], "istanbul"), [task]);
  const light = todo({ title: "IŞIK" });
  assert.deepEqual(searchAgendaTodos([light], "ışık"), [light]);
  const composed = "Î";
  const decomposed = composed.normalize("NFD");
  const composedTask = todo({ title: composed });
  const decomposedTask = todo({ title: decomposed });
  assert.deepEqual(searchAgendaTodos([composedTask], decomposed), [composedTask]);
  assert.deepEqual(searchAgendaTodos([decomposedTask], composed), [decomposedTask]);
});

test("Agenda search preserves literal punctuation in tasks and queries", () => {
  const caret = todo({ title: "Calculate 2^3" });
  const backtick = todo({ title: "Use `code`" });
  const plain = todo({ title: "Calculate 23" });
  const todos = [caret, backtick, plain];
  assert.deepEqual(searchAgendaTodos(todos, "^"), [caret]);
  assert.deepEqual(searchAgendaTodos(todos, "2^3"), [caret]);
  assert.deepEqual(searchAgendaTodos(todos, "`"), [backtick]);
});

test("Agenda search matches Hangul syllables rather than partial Jamo sequences", () => {
  const task = todo({ title: "가사 정리" });
  const other = todo({ title: "가상 회의" });
  assert.deepEqual(searchAgendaTodos([task, other], "가사"), [task]);
  assert.deepEqual(searchAgendaTodos([task, other], "가사".normalize("NFD")), [task]);
});

test("buildAgenda orders offset calendar instants and local deadlines across the DST boundary", () => {
  const agenda = buildAgenda({
    events: [event({ id: "dst", start: "2026-03-08T09:30:00Z", end: "2026-03-08T10:00:00Z" })],
    todos: [
      todo({ key: "early", dueDate: "2026-03-08", dueTime: "00:30" }),
      todo({ key: "late-overdue", dueDate: "2026-03-07", dueTime: "20:00" }),
      todo({ key: "early-overdue", dueDate: "2026-03-06", dueTime: "21:00" }),
    ],
    startDate: "2026-03-08",
    days: 1,
    now: new Date("2026-03-08T10:30:00Z"),
  });

  assert.deepEqual(
    agenda.days[0].timed.map((entry) => (entry.kind === "todo" ? entry.todo.key : entry.event.id)),
    ["early", "dst"],
  );
  assert.deepEqual(
    agenda.overdue.map((item) => item.key),
    ["early-overdue", "late-overdue"],
  );
});

test("buildAgenda preserves event assignment and order in one-day and 42-day DST windows", () => {
  const previousTZ = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const [holiday, overnight, duplicate, endsAtMidnight, crossesMidnight, midnight, lastDay] =
      identifyCalendarEvents([
        event({ id: "holiday", allDay: true, start: "2026-03-07", end: "2026-03-10" }),
        event({
          id: "overnight",
          start: "2026-03-07T23:00:00-08:00",
          end: "2026-03-08T01:00:00-08:00",
        }),
        event({
          id: "overnight",
          start: "2026-03-07T23:00:00-08:00",
          end: "2026-03-08T01:00:00-08:00",
        }),
        event({ id: "ends", start: "2026-03-08T22:00:00-07:00", end: "2026-03-09T07:00:00Z" }),
        event({ id: "crosses", start: "2026-03-09T06:30:00Z", end: "2026-03-09T07:30:00Z" }),
        event({ id: "point", start: "2026-03-09T00:00:00", end: "2026-03-09T00:00:00" }),
        event({ id: "last", allDay: true, start: "2026-04-18", end: "2026-04-20" }),
      ]);
    const reminder = todo({
      key: "deadline",
      source: "reminders",
      dueDate: "2026-03-08",
      dueTime: "03:15",
    });
    const input = {
      events: [
        midnight,
        crossesMidnight,
        holiday,
        overnight,
        duplicate,
        lastDay,
        endsAtMidnight,
        event({ id: "before", start: "2026-03-07T23:00:00", end: "2026-03-08T00:00:00" }),
        event({ id: "after", start: "2026-04-19T00:00:00", end: "2026-04-19T00:00:00" }),
        event({ id: "invalid", start: "unreadable", end: "2026-03-09T12:00:00" }),
        event({ id: "reversed", start: "2026-03-09T13:00:00", end: "2026-03-09T12:00:00" }),
      ],
      todos: [reminder],
      startDate: "2026-03-08",
      now: new Date("2026-03-08T00:30:00-08:00"),
    };
    const timed = (item: CalendarEventItem) => ({
      kind: "event",
      key: calendarEventKey(item),
      event: item,
    });
    const expectedDays = Array.from({ length: 42 }, (_, i) => ({
      date: new Date(Date.UTC(2026, 2, 8 + i)).toISOString().slice(0, 10),
      allDay: i < 2 ? [holiday] : i === 41 ? [lastDay] : [],
      timed:
        i === 0
          ? [
              timed(overnight),
              timed(duplicate),
              { kind: "todo", key: "todo:deadline", todo: reminder },
              timed(endsAtMidnight),
              timed(crossesMidnight),
            ]
          : i === 1
            ? [timed(crossesMidnight), timed(midnight)]
            : [],
      anytime: [],
    }));
    for (const days of [1, 42]) {
      assert.deepEqual(buildAgenda({ ...input, days }), {
        days: expectedDays.slice(0, days),
        overdue: [],
        undated: [],
      });
    }
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});

test("getAvailableSlots unions overlapping events, uses quarter-hour starts, and honors all-day busy", () => {
  const slots = getAvailableSlots(
    [
      event({ start: "2026-09-22T09:00:00", end: "2026-09-22T10:20:00" }),
      event({ id: "event-2", start: "2026-09-22T10:00:00", end: "2026-09-22T11:00:00" }),
    ],
    "2026-09-22",
    30,
    now,
    9,
    12,
  );

  assert.equal(slots[0].start.toTimeString().slice(0, 5), "11:00");
  assert.equal(slots[0].end.toTimeString().slice(0, 5), "11:30");
  assert.equal(
    getAvailableSlots(
      [event({ allDay: true, start: "2026-09-22", end: "2026-09-23" })],
      "2026-09-22",
      30,
      now,
    ).length,
    0,
  );
  assert.equal(getAvailableSlots([], "2026-09-21", 30, now).length, 0);
});

test("findRelatedTodos normalizes titles and returns suggestions without merging duplicates", () => {
  const source = todo({ key: "source", title: "Plan café launch" });
  const related = todo({ key: "related", title: "Cafe launch checklist" });
  const duplicateTitle = todo({ key: "duplicate", title: "Plan cafe launch" });
  const unrelated = todo({ key: "other", title: "File expenses" });

  assert.deepEqual(
    findRelatedTodos(source, [source, related, duplicateTitle, unrelated]).map((item) => item.key),
    ["duplicate", "related"],
  );
});

test("findTimedTwin offers a same-day timed reminder's time for a Google task", () => {
  const task = todo({ key: "task", title: "🏋️‍♂️Gym: Pull Day", dueDate: "2026-11-12" });
  const twin = todo({
    key: "reminder",
    source: "reminders",
    title: "🏋️ Gym: pull day",
    dueDate: "2026-11-12",
    dueTime: "13:30",
  });
  const otherDay = { ...twin, key: "other-day", dueDate: "2026-11-13" };
  const untimed = { ...twin, key: "untimed", dueTime: null };
  const looser = { ...twin, key: "looser", title: "Gym: Push Day" };
  const done = { ...twin, key: "done", completed: true };

  assert.equal(findTimedTwin(task, [otherDay, untimed, looser, done, twin])?.key, "reminder");
  assert.equal(findTimedTwin(task, [otherDay, untimed, looser, done]), undefined);
  // Only a Google task without a time needs one; reminders already carry theirs.
  assert.equal(findTimedTwin({ ...task, dueTime: "09:00" }, [twin]), undefined);
  assert.equal(findTimedTwin({ ...task, dueDate: null }, [twin]), undefined);
  assert.equal(findTimedTwin({ ...twin, dueTime: null, key: "r2" }, [twin]), undefined);
});

test("findTimedTwin distinguishes titles that differ by a standalone Hangul syllable", () => {
  const task = todo({ title: "집 청소" });
  const twin = todo({ key: "twin", source: "reminders", title: "집 청소", dueTime: "13:30" });
  const other = { ...twin, key: "other", title: "방 청소" };

  assert.equal(findTimedTwin(task, [other]), undefined);
  assert.equal(findTimedTwin(task, [other, twin]), twin);
});

test("buildTodos scopes Google task keys by list and provider id", () => {
  const tasks: SourceResult<TaskItem> = {
    state: "ok",
    items: [
      {
        id: "shared-id",
        listId: "list-a",
        listTitle: "A",
        title: "First",
        notes: null,
        due: null,
        completed: false,
        completedAt: null,
      },
      {
        id: "shared-id",
        listId: "list-b",
        listTitle: "B",
        title: "Second",
        notes: null,
        due: null,
        completed: false,
        completedAt: null,
      },
    ],
  };

  assert.deepEqual(
    buildTodos(tasks, undefined).map((item) => item.key),
    ["task:list-a:shared-id", "task:list-b:shared-id"],
  );
});

test("buildAgenda keeps zero-length timed events, such as a Google event that starts and ends at 10:00", () => {
  const pointInTime = event({
    id: "point",
    title: "Remove old account",
    start: "2026-09-22T10:00:00",
    end: "2026-09-22T10:00:00",
  });
  const midnight = event({
    id: "midnight",
    title: "Midnight check",
    start: "2026-09-23T00:00:00",
    end: "2026-09-23T00:00:00",
  });
  const reversed = event({
    id: "reversed",
    title: "Bad range",
    start: "2026-09-22T11:00:00",
    end: "2026-09-22T10:00:00",
  });
  const agenda = buildAgenda({
    events: [pointInTime, midnight, reversed],
    todos: [],
    startDate: "2026-09-22",
    days: 2,
    now,
  });
  const titles = (index: number) =>
    agenda.days[index].timed.map((entry) => (entry.kind === "event" ? entry.event.title : ""));
  assert.deepEqual(titles(0), ["Remove old account"]);
  assert.deepEqual(titles(1), ["Midnight check"]);
  assert.deepEqual(
    groupByDay([pointInTime, midnight], [], ["2026-09-22", "2026-09-23"])
      .get("2026-09-23")
      ?.timed.map((item) => item.title),
    ["Midnight check"],
  );
});

test("groupByDay shows the visible tail of long events without including their exclusive end", () => {
  const allDay = event({ allDay: true, start: "2026-07-14", end: "2026-09-23" });
  const timed = event({ start: "2026-07-14T09:00:00", end: "2026-09-23T00:00:00" });
  const dates = ["2026-09-21", "2026-09-22", "2026-09-23"];
  const grouped = groupByDay([allDay, timed], [], dates);

  assert.deepEqual([...grouped.keys()], dates);
  assert.deepEqual(grouped.get("2026-09-21"), { allDay: [allDay], timed: [timed], todos: [] });
  assert.deepEqual(grouped.get("2026-09-22"), { allDay: [allDay], timed: [timed], todos: [] });
  assert.deepEqual(grouped.get("2026-09-23"), { allDay: [], timed: [], todos: [] });
});

test("getAvailableSlots ignores zero-length events, which take up no time", () => {
  const slots = getAvailableSlots(
    [event({ id: "point", start: "2026-09-23T10:00:00", end: "2026-09-23T10:00:00" })],
    "2026-09-23",
    30,
    now,
  );
  const starts = slots.map((slot) => slot.start.toTimeString().slice(0, 5));
  assert.ok(starts.includes("09:45"), "9:45–10:15 stays free around a 10:00 point event");
  assert.ok(starts.includes("10:00"));
});

test("a month grid has only the weeks the month touches", () => {
  assert.equal(monthGridDays("2026-02-01"), 28);
  assert.equal(monthGridDays("2026-11-01"), 35);
  assert.equal(monthGridDays("2026-08-01"), 42);
});

test("groupByDay orders timed events by instant across offsets", () => {
  const earlier = event({
    id: "earlier",
    start: "2026-09-22T09:00:00+01:00",
    end: "2026-09-22T09:15:00+01:00",
  });
  const later = event({
    id: "later",
    start: "2026-09-22T08:30:00Z",
    end: "2026-09-22T08:45:00Z",
  });
  const day = toISODate(new Date(earlier.start));
  assert.deepEqual(groupByDay([later, earlier], [], [day]).get(day)?.timed, [earlier, later]);
});

test("agendaDaySections keeps past days inline, preserves today's Earlier disclosure, and excludes ended events from empty", () => {
  const agenda = buildAgenda({
    events: [
      event({
        id: "past",
        title: "Team offsite planning",
        start: "2026-09-20T10:00:00",
        end: "2026-09-20T12:00:00",
      }),
      event({
        id: "today-ended",
        title: "Morning standup",
        start: "2026-09-22T09:30:00",
        end: "2026-09-22T09:45:00",
      }),
      event({
        id: "today-upcoming",
        title: "Design review",
        start: "2026-09-22T11:00:00",
        end: "2026-09-22T12:00:00",
      }),
      event({
        id: "future",
        title: "Dentist",
        start: "2026-09-23T14:00:00",
        end: "2026-09-23T15:00:00",
      }),
    ],
    todos: [
      todo({
        key: "today-timed",
        source: "reminders",
        dueDate: "2026-09-22",
        dueTime: "09:00",
      }),
    ],
    startDate: "2026-09-20",
    days: 4,
    now,
  });

  // Past day with ended event: shown inline (not under Earlier) and not empty.
  const pastWithEvent = agendaDaySections(agenda.days[0], now);
  assert.equal(pastWithEvent.empty, false);
  assert.deepEqual(pastWithEvent.earlier, []);
  assert.deepEqual(
    pastWithEvent.active.map((entry) => (entry.kind === "event" ? entry.event.title : "")),
    ["Team offsite planning"],
  );

  // Truly empty past day: remains empty.
  const pastEmpty = agendaDaySections(agenda.days[1], now);
  assert.equal(pastEmpty.empty, true);
  assert.deepEqual(pastEmpty.earlier, []);
  assert.deepEqual(pastEmpty.active, []);

  // Today: ended events go to Earlier; timed reminders and upcoming events stay active.
  const todayMixed = agendaDaySections(agenda.days[2], now);
  assert.equal(todayMixed.empty, false);
  assert.deepEqual(
    todayMixed.earlier.map((entry) => (entry.kind === "event" ? entry.event.title : "")),
    ["Morning standup"],
  );
  assert.deepEqual(
    todayMixed.active.map((entry) => (entry.kind === "event" ? entry.event.title : entry.todo.key)),
    ["today-timed", "Design review"],
  );

  // Future day: all timed events stay active.
  const futureDay = agendaDaySections(agenda.days[3], now);
  assert.equal(futureDay.empty, false);
  assert.deepEqual(futureDay.earlier, []);
  assert.deepEqual(
    futureDay.active.map((entry) => (entry.kind === "event" ? entry.event.title : "")),
    ["Dentist"],
  );

  // Today with only ended events: keeps Earlier disclosure and is NOT empty.
  const lateNow = new Date("2026-09-22T20:00:00");
  const todayOnlyEnded = buildAgenda({
    events: [
      event({
        id: "today-only",
        title: "Morning standup",
        start: "2026-09-22T09:30:00",
        end: "2026-09-22T09:45:00",
      }),
    ],
    todos: [],
    startDate: "2026-09-22",
    days: 1,
    now: lateNow,
  });
  const lateSections = agendaDaySections(todayOnlyEnded.days[0], lateNow);
  assert.equal(lateSections.empty, false);
  assert.deepEqual(lateSections.active, []);
  assert.deepEqual(
    lateSections.earlier.map((entry) => (entry.kind === "event" ? entry.event.title : "")),
    ["Morning standup"],
  );
});
