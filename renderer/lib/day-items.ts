import type { CalendarEventItem } from "@main/shared-types";

import { addDays, parseISODate, toISODate } from "./dates";
import type { Todo } from "./todos";

export interface DayItems {
  allDay: CalendarEventItem[];
  timed: CalendarEventItem[];
  todos: Todo[];
}

export function startOfWeek(iso: string): string {
  return addDays(iso, -parseISODate(iso).getDay());
}

/** Days in a month grid that starts on its first week: only the weeks the month touches. */
export function monthGridDays(monthStart: string): number {
  const first = parseISODate(monthStart);
  const length = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate();
  return Math.ceil((first.getDay() + length) / 7) * 7;
}

function eventDayBounds(event: CalendarEventItem): { start: string; end: string } {
  if (event.allDay) {
    return { start: event.start.slice(0, 10), end: event.end.slice(0, 10) };
  }
  const startTime = new Date(event.start).getTime();
  // An event ending exactly at midnight doesn't occupy the next day; a zero-length event
  // (end equals start) still occupies the day it starts on.
  return {
    start: toISODate(new Date(startTime)),
    end: toISODate(new Date(Math.max(startTime, new Date(event.end).getTime() - 1))),
  };
}

export function groupByDay(
  events: CalendarEventItem[],
  todos: Todo[],
  dates: string[],
): Map<string, DayItems> {
  const map = new Map<string, DayItems>(
    dates.map((date) => [date, { allDay: [], timed: [], todos: [] }]),
  );
  for (const event of events) {
    const { start, end } = eventDayBounds(event);
    for (const [date, bucket] of map) {
      if (event.allDay) {
        if (date === start || (date > start && date < end)) bucket.allDay.push(event);
      } else if (date >= start && date <= end) {
        bucket.timed.push(event);
      }
    }
  }
  for (const todo of todos) if (todo.dueDate) map.get(todo.dueDate)?.todos.push(todo);
  for (const bucket of map.values()) {
    bucket.timed.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
    bucket.todos.sort((a, b) => (a.dueTime ?? "99").localeCompare(b.dueTime ?? "99"));
  }
  return map;
}
