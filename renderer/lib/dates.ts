import type { CalendarEventItem } from "@main/shared-types";

const pad = (n: number) => String(n).padStart(2, "0");

export function toISODate(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** The local calendar day of an instant. An ISO instant's first ten characters are its UTC day. */
export function localDateOf(instant: string): string {
  return toISODate(new Date(instant));
}

export function todayISO(): string {
  return toISODate(new Date());
}

export function parseISODate(iso: string): Date {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function addDays(iso: string, days: number): string {
  const date = parseISODate(iso);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

export function formatClock(time: string): string {
  const [h, m] = time.split(":").map(Number);
  const date = new Date();
  date.setHours(h, m, 0, 0);
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function formatTimeOfDay(iso: string): string {
  return new Date(iso).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function shortDate(iso: string): string {
  return parseISODate(iso).toLocaleDateString([], { month: "short", day: "numeric" });
}

export function dayHeading(iso: string): string {
  const today = todayISO();
  if (iso === today) return "Today";
  if (iso === addDays(today, 1)) return "Tomorrow";
  return parseISODate(iso).toLocaleDateString([], {
    weekday: "long",
    month: "short",
    day: "numeric",
  });
}

export type DueColor = "red" | "orange" | "blue" | "secondary";

export function formatDue(date: string, time: string | null): { label: string; color: DueColor } {
  const today = todayISO();
  const clock = time ? ` ${formatClock(time)}` : "";
  if (date < today) return { label: `Overdue · ${shortDate(date)}`, color: "red" };
  if (date === today) return { label: `Today${clock}`, color: "orange" };
  if (date === addDays(today, 1)) return { label: `Tomorrow${clock}`, color: "blue" };
  return { label: `${shortDate(date)}${clock}`, color: "secondary" };
}

export type DueTone = "overdue" | "today" | "later";

/** KiteTasks-style due label: "Today", "Tomorrow 9:00 AM", "5 days ago", "2 weeks ago". */
export function relativeDue(
  date: string,
  time: string | null,
  now: Date = new Date(),
): { label: string; tone: DueTone } {
  const today = toISODate(now);
  const clock = time ? ` ${formatClock(time)}` : "";
  if (date < today) {
    const days = Math.round(
      (parseISODate(today).getTime() - parseISODate(date).getTime()) / 86_400_000,
    );
    const label =
      days <= 1
        ? "Yesterday"
        : days < 7
          ? `${days} days ago`
          : days < 14
            ? "A week ago"
            : days < 30
              ? `${Math.floor(days / 7)} weeks ago`
              : days < 60
                ? "A month ago"
                : days < 365
                  ? `${Math.floor(days / 30)} months ago`
                  : "Over a year ago";
    return { label, tone: "overdue" };
  }
  if (date === today) {
    const nowClock = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
    return { label: `Today${clock}`, tone: time && time < nowClock ? "overdue" : "today" };
  }
  if (date === addDays(today, 1)) return { label: `Tomorrow${clock}`, tone: "later" };
  return { label: `${shortDate(date)}${clock}`, tone: "later" };
}

/** The local day an event starts. Use it to label one event, such as in meeting prep. */
export function eventStartDay(event: CalendarEventItem): string {
  return event.allDay ? event.start.slice(0, 10) : localDateOf(event.start);
}

/** The day an event is listed under: its start day, or today if it started earlier. */
export function eventDayKey(event: CalendarEventItem): string {
  const key = eventStartDay(event);
  const today = todayISO();
  return key < today ? today : key;
}

export function eventTimeRange(event: CalendarEventItem): string {
  return event.allDay
    ? "All day"
    : `${formatTimeOfDay(event.start)} – ${formatTimeOfDay(event.end)}`;
}

export function eventContinuationLabel(event: CalendarEventItem, date: string): string | undefined {
  if (event.allDay || !(new Date(event.start) < parseISODate(date))) return undefined;
  return new Date(event.end) > parseISODate(addDays(date, 1))
    ? "Continues"
    : `Until ${formatTimeOfDay(event.end)}`;
}

export function isEventPast(event: CalendarEventItem): boolean {
  return !event.allDay && new Date(event.end).getTime() < Date.now();
}

export function formatMailDate(iso: string): string {
  const date = new Date(iso);
  return toISODate(date) === todayISO()
    ? formatTimeOfDay(iso)
    : date.toLocaleDateString([], { month: "short", day: "numeric" });
}
