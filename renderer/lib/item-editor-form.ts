import type { CalendarEventItem } from "@main/shared-types";
import { calendarDescriptionText } from "./calendar-description";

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

export function localDateTimeInput(value: string | Date): string {
  const date = typeof value === "string" ? new Date(value) : value;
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

export function eventEditorFields(event: CalendarEventItem): ItemEditorFields {
  return {
    title: event.title,
    notes: calendarDescriptionText(event),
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

export function eventTimeErrors(
  fields: Pick<ItemEditorFields, "allDay" | "start" | "end">,
  original?: CalendarEventItem | null,
): { start?: string; end?: string } {
  const invalidRange = { end: "End must be after the start." };
  if (fields.allDay) {
    return fields.start && fields.end && fields.end >= fields.start ? {} : invalidRange;
  }
  const timedEvent = original?.allDay === false ? original : undefined;
  const start = new Date(
    timedInputWithOriginalOffset(fields.start, timedEvent?.start) ?? fields.start,
  );
  const end = new Date(timedInputWithOriginalOffset(fields.end, timedEvent?.end) ?? fields.end);
  const missingLocalTime = "This time does not exist in your local time zone.";
  const startMissing =
    Number.isFinite(start.getTime()) && localDateTimeInput(start) !== fields.start;
  const endMissing = Number.isFinite(end.getTime()) && localDateTimeInput(end) !== fields.end;
  if (startMissing || endMissing) {
    return {
      start: startMissing ? missingLocalTime : undefined,
      end: endMissing ? missingLocalTime : undefined,
    };
  }
  if (end > start) return {};
  if (
    original != null &&
    original.provider !== "apple" &&
    !original.allDay &&
    new Date(original.start).getTime() === new Date(original.end).getTime() &&
    !eventTimesChanged(original, fields)
  )
    return {};
  return invalidRange;
}

export function eventTimesAreValid(
  fields: Pick<ItemEditorFields, "allDay" | "start" | "end">,
  original?: CalendarEventItem | null,
): boolean {
  const { start, end } = eventTimeErrors(fields, original);
  return !start && !end;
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
  return fields.notes === calendarDescriptionText(original) ? undefined : fields.notes;
}
