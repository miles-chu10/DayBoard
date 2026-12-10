// The People card: what DayBoard already knows about one person, gathered on this Mac from
// mail, calendar and to-dos. Nothing is enriched from the web.

import type { CalendarEventItem, MailItem } from "@main/shared-types";

import type { Todo } from "./todos";

export interface PersonSummary {
  lastMeeting: CalendarEventItem | null;
  nextMeeting: CalendarEventItem | null;
  /** Meetings with this person in the window the calendar covers (about six weeks each way). */
  meetingCount: number;
  /** Newest first, one per thread. */
  threads: MailItem[];
  /** Open to-dos that name this person by full name or email address. */
  todos: Todo[];
}

const MAX_THREADS = 3;
const MAX_TODOS = 3;
const OPEN_DELAY = 400;
const CLOSE_DELAY = 200;

export function createPersonCardVisibility(setOpen: (open: boolean) => void) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => clearTimeout(timer);
  const schedule = (next: boolean, delay: number) => {
    cancel();
    timer = setTimeout(() => setOpen(next), delay);
  };
  return {
    enter(open: boolean) {
      if (open) cancel();
      else schedule(true, OPEN_DELAY);
    },
    leave: () => schedule(false, CLOSE_DELAY),
    change(next: boolean) {
      cancel();
      setOpen(next);
    },
    cancel,
  };
}

/** "Priya Shah <priya@x.com>" or "priya@x.com" → the bare, lower-case address, or null. */
export function emailOf(text: string): string | null {
  const match = text.match(/[^\s<>"(),;:]+@[^\s<>"(),;:]+\.[^\s<>"(),;:]+/);
  return match ? match[0].toLowerCase() : null;
}

/** A display name for an address when only the address is known: "priya.shah@x" → "Priya Shah". */
export function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join(" ");
}

function eventTime(event: CalendarEventItem, edge: "start" | "end"): number {
  const value = event[edge];
  // All-day events: YYYY-MM-DD in local time; the end date is exclusive.
  if (event.allDay) {
    const [y, m, d] = value.slice(0, 10).split("-").map(Number);
    return new Date(y, m - 1, d).getTime();
  }
  return new Date(value).getTime();
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function namesPerson(todo: Todo, email: string, fullName: string | null): boolean {
  const text = `${todo.title}\n${todo.notes ?? ""}`.toLowerCase();
  const address = new RegExp(
    String.raw`(^|[^\p{L}\p{M}\p{N}.!#$%&'*+/=?^_\x60{|}~@-])${escapeRegex(email)}(?![\p{L}\p{M}\p{N}@-]|\.[\p{L}\p{M}\p{N}-])`,
    "u",
  );
  if (address.test(text)) return true;
  if (!fullName) return false;
  const escaped = escapeRegex(fullName.toLowerCase());
  return new RegExp(`(^|[^\\p{L}])${escaped}($|[^\\p{L}])`, "u").test(text);
}

export function summarizePerson(input: {
  email: string;
  /** Shown name, when it is a real name and not just the address. */
  name: string | null;
  now: Date;
  events: CalendarEventItem[];
  mail: MailItem[];
  todos: Todo[];
}): PersonSummary {
  const email = input.email.toLowerCase();
  const now = input.now.getTime();
  const seen = new Set<string>();
  const meetings = input.events
    .filter((event) => event.attendees.some((attendee) => emailOf(attendee) === email))
    .filter((event) => (seen.has(event.id) ? false : (seen.add(event.id), true)))
    .sort((a, b) => eventTime(a, "start") - eventTime(b, "start"));
  const past = meetings.filter((event) => eventTime(event, "end") <= now);
  const next = meetings.find((event) => eventTime(event, "end") > now) ?? null;

  const threads: MailItem[] = [];
  const threadIds = new Set<string>();
  for (const message of [...input.mail].sort((a, b) => Date.parse(b.date) - Date.parse(a.date))) {
    if (threadIds.has(message.threadId)) continue;
    threadIds.add(message.threadId);
    threads.push(message);
    if (threads.length === MAX_THREADS) break;
  }

  // A single first name is too common to match on; only a full name or the address counts.
  const fullName = input.name && /\S\s+\S/.test(input.name.trim()) ? input.name.trim() : null;
  const todos = input.todos
    .filter((todo) => !todo.completed && namesPerson(todo, email, fullName))
    .slice(0, MAX_TODOS);

  return {
    lastMeeting: past.at(-1) ?? null,
    nextMeeting: next,
    meetingCount: meetings.length,
    threads,
    todos,
  };
}
