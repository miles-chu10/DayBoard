import assert from "node:assert/strict";
import test from "node:test";

import { eventTimeErrors } from "../lib/item-editor-form";
import { eventDraft, eventFields, eventFieldsChanged, eventMovedBy } from "./event-edit";

function event(overrides: Record<string, unknown> = {}) {
  return {
    id: "e1",
    title: "Design review",
    start: new Date(2026, 9, 20, 14, 0).toISOString(),
    end: new Date(2026, 9, 20, 15, 0).toISOString(),
    allDay: false,
    location: "Room 4",
    description: "<p>Agenda</p>",
    htmlLink: null,
    meetLink: null,
    calendarId: "primary",
    calendarName: "Calendar",
    calendarColor: null,
    attendees: [],
    ...overrides,
  };
}

test("an untouched event has nothing to save and no changed times", () => {
  const item = event();
  const fields = eventFields(item);
  assert.deepEqual(fields, {
    title: "Design review",
    location: "Room 4",
    allDay: false,
    start: "2026-10-20T14:00",
    end: "2026-10-20T15:00",
  });
  assert.equal(eventFieldsChanged(item, fields), false);
  assert.equal(eventDraft(item, fields)?.timesChanged, false);
});

test("a retitled event keeps its times and never sends a description", () => {
  const item = event();
  const draft = eventDraft(item, { ...eventFields(item), title: " Design sync " });
  assert.deepEqual(draft, {
    title: "Design sync",
    location: "Room 4",
    allDay: false,
    start: item.start,
    end: item.end,
    timesChanged: false,
  });
  assert.equal("description" in (draft ?? {}), false);
});

test("a title edit can be saved when the event spans the fall-back transition", () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const item = event({ start: "2026-11-01T08:45:00Z", end: "2026-11-01T09:15:00Z" });
    const fields = { ...eventFields(item), title: "Renamed" };
    assert.equal(fields.start, "2026-11-01T01:45");
    assert.equal(fields.end, "2026-11-01T01:15");
    assert.deepEqual(eventDraft(item, fields), {
      title: "Renamed",
      location: item.location,
      allDay: false,
      start: item.start,
      end: item.end,
      timesChanged: false,
    });
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test("an end-only edit keeps the original start in the second repeated hour", () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const item = event({ start: "2026-11-01T09:30:00Z", end: "2026-11-01T10:00:00Z" });
    const fields = { ...eventFields(item), end: "2026-11-01T02:15" };
    assert.equal(fields.start, "2026-11-01T01:30");
    assert.deepEqual(eventDraft(item, fields), {
      title: item.title,
      location: item.location,
      allDay: false,
      start: item.start,
      end: "2026-11-01T10:15:00.000Z",
      timesChanged: true,
    });
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

const repeatedHourEdits = [
  { field: "end", clock: "01:50", instant: "2026-11-01T09:50:00.000Z" },
  { field: "start", clock: "01:20", instant: "2026-11-01T09:20:00.000Z" },
] as const;

for (const { field, clock, instant } of repeatedHourEdits) {
  test(`an edited ${field} stays in the second repeated hour`, () => {
    const previousTimezone = process.env.TZ;
    process.env.TZ = "America/Los_Angeles";
    try {
      const item = event({ start: "2026-11-01T09:15:00Z", end: "2026-11-01T09:45:00Z" });
      const draft = eventDraft(item, { ...eventFields(item), [field]: `2026-11-01T${clock}` });
      assert.deepEqual(draft, {
        title: item.title,
        location: item.location,
        allDay: false,
        start: item.start,
        end: item.end,
        [field]: instant,
        timesChanged: true,
      });
    } finally {
      if (previousTimezone === undefined) delete process.env.TZ;
      else process.env.TZ = previousTimezone;
    }
  });
}

test("an empty title or an end before the start can't be saved", () => {
  const item = event();
  assert.equal(eventDraft(item, { ...eventFields(item), title: " " }), null);
  assert.equal(eventDraft(item, { ...eventFields(item), end: "2026-10-20T13:00" }), null);
});

test("panel event validation identifies each missing local time and recovers after correction", () => {
  const previousTimezone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const item = event({ start: "2027-03-14T09:00:00Z", end: "2027-03-14T11:00:00Z" });
    const fields = eventFields(item);
    const missing = "2027-03-14T02:30";
    const message = "This time does not exist in your local time zone.";
    for (const field of ["start", "end"] as const) {
      const invalid = { ...fields, [field]: missing };
      assert.equal(eventDraft(item, invalid), null);
      assert.equal(eventTimeErrors(invalid, item)[field], message);
      assert.equal(eventTimeErrors(invalid, item)[field === "start" ? "end" : "start"], undefined);
      const untitled = { ...invalid, title: "" };
      assert.equal(eventTimeErrors(untitled, item)[field], message);
    }
    assert.deepEqual(eventTimeErrors({ ...fields, start: missing, end: missing }, item), {
      start: message,
      end: message,
    });

    const corrected = { ...fields, start: "2027-03-14T03:30" };
    assert.deepEqual(eventTimeErrors(corrected, item), {});
    assert.deepEqual(eventDraft(item, corrected), {
      title: item.title,
      location: item.location,
      allDay: false,
      start: "2027-03-14T10:30:00.000Z",
      end: item.end,
      timesChanged: true,
    });
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test("panel event validation keeps overnight ranges and inclusive all-day dates valid", () => {
  const item = event();
  const overnight = {
    ...eventFields(item),
    start: "2026-10-20T23:30",
    end: "2026-10-21T00:30",
  };
  assert.deepEqual(eventTimeErrors(overnight, item), {});
  assert.equal(eventDraft(item, overnight)?.timesChanged, true);
  const reversed = { ...overnight, end: "2026-10-20T22:30" };
  assert.deepEqual(eventTimeErrors(reversed, item), { end: "End must be after the start." });
  assert.equal(eventDraft(item, reversed), null);

  const allDay = event({ allDay: true, start: "2027-03-14", end: "2027-03-15" });
  const allDayFields = { ...eventFields(allDay), end: "2027-03-15" };
  assert.deepEqual(eventTimeErrors(allDayFields, allDay), {});
  assert.equal(eventDraft(allDay, allDayFields)?.end, "2027-03-16");
});

test("a location edit on a zero-length Google event keeps the provider times", () => {
  const start = new Date(2026, 9, 20, 14, 0, 30).toISOString();
  const item = event({ start, end: start });
  const fields = { ...eventFields(item), location: "Room 5" };
  assert.equal(eventFieldsChanged(item, fields), true);
  assert.deepEqual(eventDraft(item, fields), {
    title: item.title,
    location: "Room 5",
    allDay: false,
    start,
    end: start,
    timesChanged: false,
  });
  assert.equal(eventDraft(item, { ...fields, start: "2026-10-20T15:00" }), null);
  assert.equal(eventDraft(event(), fields), null);
  assert.equal(eventMovedBy(item, 1), null);
});

test("moving a timed event a day keeps its clock time and length", () => {
  const item = event();
  assert.deepEqual(eventMovedBy(item, 1), {
    title: "Design review",
    location: "Room 4",
    allDay: false,
    start: new Date(2026, 9, 21, 14, 0).toISOString(),
    end: new Date(2026, 9, 21, 15, 0).toISOString(),
    timesChanged: true,
  });
});

test("moving an all-day event a day keeps its exclusive end one past the last day", () => {
  const item = event({ allDay: true, start: "2026-10-30", end: "2026-11-01" });
  assert.deepEqual(eventFields(item), {
    title: "Design review",
    location: "Room 4",
    allDay: true,
    start: "2026-10-30",
    end: "2026-10-31",
  });
  const moved = eventMovedBy(item, 1);
  assert.equal(moved?.start, "2026-10-31");
  assert.equal(moved?.end, "2026-11-02");
  assert.equal(moved?.timesChanged, true);
});
