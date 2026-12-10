import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import path from "node:path";
import test from "node:test";
import { URL } from "node:url";

import { build } from "esbuild";

const root = new URL("..", import.meta.url).pathname;

async function load() {
  const result = await build({
    entryPoints: [path.join(root, "renderer/lib/item-editor-form.ts")],
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    logLevel: "silent",
  });
  return import(
    `data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`
  );
}

const event = (overrides = {}) => ({
  id: "occurrence-1",
  calendarId: "calendar-1",
  calendarName: "Work",
  calendarColor: null,
  title: "Planning",
  description: "<p>Line one</p><p>Line two</p>",
  location: null,
  start: "2026-09-22T16:00:00.000Z",
  end: "2026-09-22T17:00:00.000Z",
  allDay: false,
  htmlLink: null,
  meetLink: null,
  attendees: [],
  ...overrides,
});

test("task and reminder forms do not require calendar times to save", async () => {
  const form = await load();
  assert.equal(form.eventTimesAreValid({ allDay: false, start: "", end: "" }), false);
  assert.equal(form.itemEditorCanSave("task", { allDay: false, start: "", end: "" }), true);
  assert.equal(form.itemEditorCanSave("reminder", { allDay: false, start: "", end: "" }), true);
  assert.equal(form.itemEditorCanSave("event", { allDay: false, start: "", end: "" }), false);
  assert.equal(
    form.reminderDueChanged(
      { dueDate: "2026-09-24", dueTime: "09:30" },
      { dueDate: "2026-09-24", dueTime: "09:30" },
    ),
    false,
  );
});

test("all-day form dates stay inclusive while provider payload dates stay exclusive", async () => {
  const form = await load();
  const fields = form.eventEditorFields(
    event({ allDay: true, start: "2026-10-02", end: "2026-10-05" }),
  );
  assert.equal(fields.start, "2026-10-02");
  assert.equal(fields.end, "2026-10-04");
  assert.equal(form.nextCalendarDate(fields.end), "2026-10-05");
  assert.equal(form.eventTimesAreValid(fields), true);
});

test("nonexistent spring-forward start and end times cannot be saved", async () => {
  const form = await load();
  const previousTimezone = process.env.TZ;
  process.env.TZ = "America/Los_Angeles";
  try {
    const original = event({
      start: "2027-03-14T09:00:00.000Z",
      end: "2027-03-14T11:00:00.000Z",
    });
    const fields = form.eventEditorFields(original);
    const missing = "2027-03-14T02:30";
    assert.equal(form.itemEditorCanSave("event", { ...fields, start: missing }, original), false);
    assert.equal(form.itemEditorCanSave("event", { ...fields, end: missing }, original), false);
    assert.equal(
      form.itemEditorCanSave("event", { ...fields, start: "2027-03-14T03:30" }, original),
      true,
    );
  } finally {
    if (previousTimezone === undefined) delete process.env.TZ;
    else process.env.TZ = previousTimezone;
  }
});

test("unchanged calendar description and reminder deadline are omitted from provider changes", async () => {
  const form = await load();
  const original = event();
  const fields = form.eventEditorFields(original);
  assert.equal(fields.notes, "Line one\nLine two");
  assert.equal(form.changedCalendarDescription(original, fields), undefined);
  assert.equal(
    form.reminderDueChanged(
      { dueDate: "2026-09-24", dueTime: null },
      { dueDate: "2026-09-24", dueTime: "" },
    ),
    false,
  );
});

test("Apple event editor initializes notes as literal plain text", async () => {
  const form = await load();
  const description = "Keep literal <draft> &amp; text";
  const original = event({ provider: "apple", description });
  assert.equal(form.eventEditorFields(original).notes, description);
});

test("Apple event description comparison preserves literal text on save", async () => {
  const form = await load();
  const notes = "Keep literal <draft> &amp; text";
  const original = event({ provider: "apple", description: notes });
  assert.equal(form.changedCalendarDescription(original, { notes }), undefined);
  const edited = `${notes} with an edit`;
  assert.equal(form.changedCalendarDescription(original, { notes: edited }), edited);
});

test("unchanged event times are omitted so the event keeps its own time zone", async () => {
  const form = await load();
  const original = event();
  const fields = form.eventEditorFields(original);
  assert.equal(form.eventTimesChanged(original, { ...fields, title: "Renamed" }), false);
  assert.equal(form.eventTimesChanged(original, { ...fields, allDay: true }), true);
  assert.equal(form.eventTimesChanged(original, { ...fields, end: "2026-09-22T11:00" }), true);
});

test("an existing zero-length Google event can be retitled without changing its range", async () => {
  const form = await load();
  const original = event({ end: "2026-09-22T09:00:00-07:00" });
  const fields = { ...form.eventEditorFields(original), title: "Renamed" };
  assert.equal(form.eventTimesChanged(original, fields), false);
  assert.equal(form.itemEditorCanSave("event", fields, original), true);
  assert.equal(form.itemEditorCanSave("event", fields, event()), false);
  assert.equal(form.itemEditorCanSave("event", fields), false);
  assert.equal(form.itemEditorCanSave("event", fields, { ...original, provider: "apple" }), false);

  const newStart = "2026-09-22T12:00";
  for (const end of ["2026-09-22T11:00", newStart]) {
    assert.equal(
      form.itemEditorCanSave("event", { ...fields, start: newStart, end }, original),
      false,
    );
  }
});

test("a refreshed copy of an item keeps its editor; a different item gets a new one", async () => {
  const form = await load();
  const opened = event();
  // What a background calendar refresh produces: the same event as a new object.
  const refreshed = { ...opened, title: "Renamed elsewhere", selectionKey: "event:x:0" };
  assert.equal(form.itemEditKey(refreshed), form.itemEditKey(opened));
  assert.notEqual(form.itemEditKey(event({ id: "occurrence-2" })), form.itemEditKey(opened));
  assert.notEqual(form.itemEditKey(event({ calendarId: "calendar-2" })), form.itemEditKey(opened));
  assert.equal(
    form.itemEditKey({ key: "task:list-1:task-1", title: "Buy milk" }),
    "task:list-1:task-1",
  );
});
