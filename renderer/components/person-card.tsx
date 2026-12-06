import { Popover, PopoverAnchor, PopoverContent, Status, Text } from "@renderer/ui";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { CalendarClock, CheckCircle2, Mail } from "lucide-react";
import type { CalendarEventItem, MailItem, SourceResult } from "@main/shared-types";

import { addDays, formatMailDate, todayISO } from "../lib/dates";
import { invoke } from "../lib/ipc";
import { emailOf, nameFromEmail, summarizePerson } from "../lib/people";
import { useAccounts, useCalendarRange, useReminders, useTasks } from "../lib/queries";
import { sourceOn, useSettings } from "../lib/settings";
import { buildTodos } from "../lib/todos";

const WINDOW_DAYS = 42;
const OPEN_DELAY = 400;
const CLOSE_DELAY = 200;

function meetingWhen(event: CalendarEventItem): string {
  const date = event.allDay ? new Date(`${event.start.slice(0, 10)}T00:00`) : new Date(event.start);
  const day = date.toLocaleDateString([], { weekday: "short", month: "short", day: "numeric" });
  return event.allDay
    ? day
    : `${day}, ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
}

function Row({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 gap-2">
      <span className="mt-0.5 shrink-0 text-tertiary [&_svg]:size-3.5" aria-hidden="true">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <Text variant="small" color="secondary">
          {label}
        </Text>
        {children}
      </div>
    </div>
  );
}

function PersonDetails({ email, name }: { email: string; name: string | null }) {
  const settings = useSettings().data;
  const today = todayISO();
  const calendarOn = sourceOn(settings, "calendar");
  const mailOn = sourceOn(settings, "mail");
  const past = useCalendarRange(addDays(today, -WINDOW_DAYS), WINDOW_DAYS, calendarOn);
  const upcoming = useCalendarRange(today, WINDOW_DAYS, calendarOn);
  const related = useQuery({
    queryKey: ["mail-person", email],
    queryFn: () =>
      invoke<SourceResult<MailItem>>("mail:related", { emails: [email], keywords: "" }),
    enabled: mailOn,
    staleTime: 5 * 60_000,
  });
  const tasks = useTasks();
  const reminders = useReminders();

  const items = <T,>(result: SourceResult<T> | undefined): T[] =>
    result?.state === "ok" ? result.items : [];
  const summary = summarizePerson({
    email,
    name,
    now: new Date(),
    events: [...items(past.data), ...items(upcoming.data)],
    mail: items(related.data),
    todos: buildTodos(tasks.data, reminders.data),
  });
  const loading =
    (calendarOn && (past.isPending || upcoming.isPending)) || (mailOn && related.isPending);
  const empty =
    !summary.lastMeeting &&
    !summary.nextMeeting &&
    !summary.threads.length &&
    !summary.todos.length;

  return (
    <div className="flex flex-col gap-3">
      {calendarOn ? (
        <Row icon={<CalendarClock />} label="Meetings">
          <div className="flex flex-col gap-1">
            {(
              [
                ["Next", summary.nextMeeting],
                ["Last", summary.lastMeeting],
              ] as const
            ).map(([label, meeting]) =>
              meeting ? (
                <div key={label} className="flex min-w-0 flex-col">
                  <Text truncate>{meeting.title}</Text>
                  <Text variant="small" color="secondary">
                    {label} · {meetingWhen(meeting)}
                  </Text>
                </div>
              ) : null,
            )}
            {!summary.nextMeeting && !summary.lastMeeting ? (
              <Text color="secondary">
                {past.isPending ? "Checking…" : "None in the last or next six weeks"}
              </Text>
            ) : null}
          </div>
        </Row>
      ) : null}
      {mailOn ? (
        <Row icon={<Mail />} label="Recent email">
          {summary.threads.length ? (
            summary.threads.map((message) => (
              <div key={message.id} className="flex min-w-0 items-baseline gap-2">
                <Text truncate className="min-w-0 flex-1">
                  {message.subject || "(no subject)"}
                </Text>
                <Text variant="small" color="secondary" className="shrink-0">
                  {formatMailDate(message.date)}
                </Text>
              </div>
            ))
          ) : (
            <Text color="secondary">
              {related.isPending ? "Checking…" : "Nothing in the last 60 days"}
            </Text>
          )}
        </Row>
      ) : null}
      {summary.todos.length ? (
        <Row icon={<CheckCircle2 />} label="Open to-dos that mention them">
          {summary.todos.map((todo) => (
            <Text key={todo.key} truncate>
              {todo.title}
            </Text>
          ))}
        </Row>
      ) : null}
      {loading && empty ? (
        <Status variant="loading">Looking through mail and calendar…</Status>
      ) : null}
    </div>
  );
}

/**
 * Wraps a person's name or address. Hovering (or focusing and pressing Enter) shows what DayBoard
 * already has on this Mac about them: the last and next meeting, recent email and open to-dos.
 */
export function PersonCard({
  person,
  name,
  children,
}: {
  /** An address, or a "Name <address>" string. */
  person: string;
  /** The display name when known separately from `person`. */
  name?: string | null;
  children: ReactNode;
}) {
  const accounts = useAccounts();
  const [open, setOpen] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const email = emailOf(person);
  const self = accounts.data?.google.email?.toLowerCase();
  if (!email || email === self) return <>{children}</>;

  const displayName = name?.trim() && !name.includes("@") ? name.trim() : null;
  const schedule = (next: boolean, delay: number) => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(next), delay);
  };
  const hover = {
    onMouseEnter: () => schedule(true, open ? 0 : OPEN_DELAY),
    onMouseLeave: () => schedule(false, CLOSE_DELAY),
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <span
          role="button"
          tabIndex={0}
          aria-haspopup="dialog"
          aria-expanded={open}
          className="cursor-default rounded-sm underline decoration-separator decoration-dotted underline-offset-4 focus-visible:outline-2 focus-visible:outline-accent"
          onClick={() => setOpen((value) => !value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" && event.key !== " ") return;
            event.preventDefault();
            setOpen((value) => !value);
          }}
          {...hover}
        >
          {children}
        </span>
      </PopoverAnchor>
      <PopoverContent
        side="bottom"
        align="start"
        className="w-80"
        onOpenAutoFocus={(event) => event.preventDefault()}
        {...hover}
      >
        <div className="mb-3 flex min-w-0 flex-col">
          <Text variant="strong" truncate>
            {displayName ?? nameFromEmail(email)}
          </Text>
          <Text variant="small" color="secondary" truncate>
            {email}
          </Text>
        </div>
        {open ? <PersonDetails email={email} name={displayName} /> : null}
      </PopoverContent>
    </Popover>
  );
}
