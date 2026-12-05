import type { CalendarEventItem } from "@main/shared-types";

export interface ItemEditorFields {
  title: string;
  notes: string;
  dueDate: string;
  dueTime: string;
  priority: string;
  allDay: boolean;
  start: string;
  end: string;
  location: string;
}

function calendarDateOffset(date: string, days: number): string {
  const [year, month, day] = date.slice(0, 10).split("-").map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

export function nextCalendarDate(date: string): string {
  return calendarDateOffset(date, 1);
}

export function previousCalendarDate(date: string): string {
  return calendarDateOffset(date, -1);
}

export function localDateTimeInput(iso: string): string {
  const date = new Date(iso);
  const offset = date.getTimezoneOffset() * 60_000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function timedInputWithOriginalOffset(value: string, original?: string): string | undefined {
  if (original === undefined) return undefined;
  if (localDateTimeInput(original) === value) return original;

  // Keep the original occurrence if that offset still produces the requested wall time.
  const date = new Date(value);
  const offsetDelta = new Date(original).getTimezoneOffset() - date.getTimezoneOffset();
  if (!offsetDelta) return undefined;
  const candidate = new Date(date.getTime() + offsetDelta * 60_000).toISOString();
  return localDateTimeInput(candidate) === value ? candidate : undefined;
}

/** Google Calendar descriptions are HTML. The editor deliberately offers plain text. */
export function plainCalendarDescription(html: string | null): string {
  if (!html) return "";
  const withBreaks = html.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n");
  // Read from globalThis so this module also type-checks where there is no DOM (unit tests).
  const Parser = (
    globalThis as {
      DOMParser?: new () => {
        parseFromString(text: string, type: string): { body: { textContent: string | null } };
      };
    }
  ).DOMParser;
  if (Parser) {
    const text = new Parser().parseFromString(withBreaks, "text/html").body.textContent ?? "";
    return text.replace(/\n{3,}/g, "\n\n").trim();
  }
  return withBreaks
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function eventEditorFields(event: CalendarEventItem): ItemEditorFields {
  return {
    title: event.title,
    notes: plainCalendarDescription(event.description),
    dueDate: "",
    dueTime: "",
    priority: "0",
    allDay: event.allDay,
    start: event.allDay ? event.start.slice(0, 10) : localDateTimeInput(event.start),
    // Calendar's all-day end is exclusive; the form is deliberately inclusive.
    end: event.allDay
      ? previousCalendarDate(event.end.slice(0, 10))
      : localDateTimeInput(event.end),
    location: event.location ?? "",
  };
}

/**
 * Identifies the item an editor is open on. A refreshed copy of the same item keeps its key, so
 * the editor and what was typed in it stay; a different item gets a new editor.
 */
export function itemEditKey(item: { key: string } | { calendarId: string; id: string }): string {
  return "calendarId" in item ? JSON.stringify(["event", item.calendarId, item.id]) : item.key;
}

export function eventTimesAreValid(
  fields: Pick<ItemEditorFields, "allDay" | "start" | "end">,
  original?: CalendarEventItem | null,
): boolean {
  if (!fields.start || !fields.end) return false;
  if (fields.allDay) return fields.end >= fields.start;
  const timedEvent = original?.allDay === false ? original : undefined;
  const start = new Date(
    timedInputWithOriginalOffset(fields.start, timedEvent?.start) ?? fields.start,
  );
  const end = new Date(timedInputWithOriginalOffset(fields.end, timedEvent?.end) ?? fields.end);
  if (end > start) return true;
  return (
    original != null &&
    original.provider !== "apple" &&
    !original.allDay &&
    new Date(original.start).getTime() === new Date(original.end).getTime() &&
    !eventTimesChanged(original, fields)
  );
}

export function itemEditorCanSave(
  kind: "task" | "reminder" | "event",
  fields: Pick<ItemEditorFields, "allDay" | "start" | "end">,
  original?: CalendarEventItem | null,
): boolean {
  return kind !== "event" || eventTimesAreValid(fields, original);
}

export function reminderDueChanged(
  original: { dueDate: string | null; dueTime: string | null },
  fields: Pick<ItemEditorFields, "dueDate" | "dueTime">,
): boolean {
  return (
    original.dueDate !== (fields.dueDate || null) || original.dueTime !== (fields.dueTime || null)
  );
}

export function eventTimesChanged(
  original: CalendarEventItem,
  fields: Pick<ItemEditorFields, "allDay" | "start" | "end">,
): boolean {
  const initial = eventEditorFields(original);
  return (
    initial.allDay !== fields.allDay || initial.start !== fields.start || initial.end !== fields.end
  );
}

export function eventTimeUpdate(
  original: CalendarEventItem,
  fields: Pick<ItemEditorFields, "allDay" | "start" | "end">,
) {
  const timesChanged = eventTimesChanged(original, fields);
  if (!timesChanged) return { start: original.start, end: original.end, timesChanged };
  if (fields.allDay) {
    return { start: fields.start, end: nextCalendarDate(fields.end), timesChanged };
  }
  const timedEvent = original.allDay ? undefined : original;
  return {
    start:
      timedInputWithOriginalOffset(fields.start, timedEvent?.start) ??
      new Date(fields.start).toISOString(),
    end:
      timedInputWithOriginalOffset(fields.end, timedEvent?.end) ??
      new Date(fields.end).toISOString(),
    timesChanged,
  };
}

export function changedCalendarDescription(
  original: CalendarEventItem,
  fields: Pick<ItemEditorFields, "notes">,
): string | undefined {
  return fields.notes === plainCalendarDescription(original.description) ? undefined : fields.notes;
}
