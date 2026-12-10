import { DetailsLayout } from "../components/details-layout";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Button,
  Callout,
  ScrollArea,
  SegmentedControl,
  SegmentedControlItem,
  Text,
} from "@renderer/ui";
import { cn } from "@renderer/ui/utils";
import { ChevronLeft, ChevronRight, Circle } from "lucide-react";
import type { CalendarEventItem } from "@main/shared-types";

import { AgendaDetailDialog } from "../components/agenda-detail-dialog";
import { AgendaList, eventEntry, todoEntry } from "../components/agenda-list";
import { EventDetail } from "../components/event-detail";
import {
  calendarEventKey as eventKey,
  identifyCalendarEvents,
  selectedCalendarEvent,
} from "../lib/calendar-identity";
import { ViewActions } from "../components/view-actions";
import { HistoryNav } from "../components/history-nav";
import type { AgendaSearch, CalendarLayout } from "../lib/agenda-search";
import { groupByDay, monthGridDays, startOfWeek, type DayItems } from "../lib/day-items";
import { contextItemKey } from "../lib/agent-context";
import { errorMessage, openSettings } from "../lib/ipc";
import { layoutDay, WEEK_HOUR_HEIGHT } from "../lib/week-layout";
import { sourceHint } from "../components/source-gate";
import { usePublishViewContext } from "../components/shell";
import {
  addDays,
  eventContinuationLabel,
  formatTimeOfDay,
  parseISODate,
  toISODate,
} from "../lib/dates";
import {
  toggleFocus,
  useAgendaState,
  useCalendarRange,
  useMail,
  useReminders,
  useTasks,
} from "../lib/queries";
import { sourceOn, useSettings } from "../lib/settings";
import { COLOR_CLASS, sourceColor, sourceColorVar } from "../lib/sources";
import { buildTodos, mergeLinkedTodos } from "../lib/todos";
import { useAgendaClock } from "../lib/use-agenda-clock";
import { AgendaView } from "./agenda-view";

const MONTH_ITEMS = 3;
const MONTH_ARROW_OFFSETS = new Map([
  ["ArrowLeft", -1],
  ["ArrowRight", 1],
  ["ArrowUp", -7],
  ["ArrowDown", 7],
]);

function ModeSwitch({
  value,
  onChange,
}: {
  value: CalendarLayout;
  onChange: (value: CalendarLayout) => void;
}) {
  return (
    <SegmentedControl
      size="small"
      value={value}
      onValueChange={(next: string) => next && onChange(next as CalendarLayout)}
      aria-label="Calendar layout"
    >
      <SegmentedControlItem value="month">Month</SegmentedControlItem>
      <SegmentedControlItem value="week">Week</SegmentedControlItem>
      <SegmentedControlItem value="schedule">Schedule</SegmentedControlItem>
    </SegmentedControl>
  );
}

export function CalendarView() {
  const search = useSearch({ from: "/calendar" });
  const navigate = useNavigate();
  const view = search.view ?? "month";
  const switchTo = (next: CalendarLayout) =>
    void navigate({
      to: "/calendar",
      search: { date: search.date, view: next === "month" ? undefined : next },
    });
  if (view === "schedule")
    return (
      <AgendaView calendarRoute modeSwitch={<ModeSwitch value="schedule" onChange={switchTo} />} />
    );
  return <CalendarGrid view={view} search={search} onSwitch={switchTo} />;
}

function CalendarGrid({
  view,
  search,
  onSwitch,
}: {
  view: "month" | "week";
  search: AgendaSearch;
  onSwitch: (view: CalendarLayout) => void;
}) {
  const now = useAgendaClock();
  const today = toISODate(now);
  const navigate = useNavigate();
  const settings = useSettings().data;
  const selected = search.date ?? today;
  const anchor = parseISODate(selected);
  const monthStart = toISODate(new Date(anchor.getFullYear(), anchor.getMonth(), 1));
  const rangeStart = view === "month" ? startOfWeek(monthStart) : startOfWeek(selected);
  const days = view === "month" ? monthGridDays(monthStart) : 7;
  const dates = Array.from({ length: days }, (_, index) => addDays(rangeStart, index));

  const calendar = useCalendarRange(rangeStart, days);
  const tasks = useTasks();
  const reminders = useReminders();
  const mail = useMail();
  const planning = useAgendaState();
  const events = useMemo(
    () => identifyCalendarEvents(calendar.data?.state === "ok" ? calendar.data.items : []),
    [calendar.data],
  );
  const allTodos = buildTodos(tasks.data, reminders.data);
  const visible = {
    tasks: sourceOn(settings, "tasks"),
    reminders: sourceOn(settings, "reminders"),
  };
  const todos = mergeLinkedTodos(allTodos, planning.data?.duplicateLinks, visible).filter(
    (todo) => !todo.completed && visible[todo.source],
  );
  const byDay = groupByDay(sourceOn(settings, "calendar") ? events : [], todos, dates);
  const messages = mail.data?.state === "ok" ? mail.data.items : [];
  const detailView = settings?.general.detailView ?? "sidebar";
  const root = useRef<HTMLDivElement>(null);
  const openedFromSelectedDay = useRef(false);
  const returnFocusKey = useRef<string | undefined>(undefined);
  useLayoutEffect(() => {
    const key = returnFocusKey.current;
    if (!key || search.item) return;
    const row = root.current?.querySelector<HTMLElement>(
      `[data-detail-anchor="${CSS.escape(key)}"] [data-agenda-row]`,
    );
    const fallback = root.current?.querySelector<HTMLElement>(
      '[role="gridcell"][aria-selected="true"]',
    );
    (row ?? fallback)?.focus({ preventScroll: true });
    returnFocusKey.current = undefined;
  }, [search.item]);

  function update(patch: Partial<AgendaSearch>) {
    void navigate({
      to: "/calendar",
      search: {
        view: search.view,
        date: search.date,
        item: search.item,
        ...patch,
      },
      replace: true,
    });
  }
  function shift(direction: -1 | 1) {
    const next =
      view === "month"
        ? toISODate(new Date(anchor.getFullYear(), anchor.getMonth() + direction, 1))
        : addDays(selected, direction * 7);
    update({ date: next === today ? undefined : next, item: undefined });
  }
  function openItem(key: string, fromSelectedDay = false) {
    openedFromSelectedDay.current = fromSelectedDay;
    update({ item: search.item === key ? undefined : key });
  }

  const selectedTodo = allTodos.find((todo) => todo.key === search.item);
  const selectedEvent = selectedTodo ? undefined : selectedCalendarEvent(events, search.item);
  usePublishViewContext({
    view: "calendar",
    title: "Calendar",
    itemKey: contextItemKey({ todo: selectedTodo, event: selectedEvent }),
  });
  function closePanel() {
    returnFocusKey.current = openedFromSelectedDay.current ? search.item : undefined;
    openedFromSelectedDay.current = false;
    update({ item: undefined });
  }
  const closeDialog = () => update({ item: undefined });
  function renderDetail(presentation: "dialog" | "panel") {
    const close = presentation === "panel" ? closePanel : closeDialog;
    if (selectedTodo)
      return (
        <AgendaDetailDialog
          key={selectedTodo.key}
          todo={selectedTodo}
          todos={allTodos}
          events={events}
          messages={messages}
          date={
            selectedTodo.dueDate && selectedTodo.dueDate >= today ? selectedTodo.dueDate : today
          }
          now={now}
          presentation={presentation}
          onClose={close}
        />
      );
    if (selectedEvent)
      return (
        <EventDetail
          key={eventKey(selectedEvent)}
          event={selectedEvent}
          presentation={presentation}
          onClose={close}
        />
      );
    return null;
  }

  const title =
    view === "month"
      ? anchor.toLocaleDateString([], { month: "long", year: "numeric" })
      : `${parseISODate(dates[0]).toLocaleDateString([], { month: "short", day: "numeric" })} – ${parseISODate(dates[6]).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}`;
  const panelDetail = detailView !== "dialog" ? renderDetail("panel") : null;
  const selectedItems = byDay.get(selected);

  return (
    <div ref={root} className="h-full">
      <DetailsLayout
        inlineMode="stack"
        storageKey="calendar"
        selectedKey={search.item ?? selected}
        label={panelDetail ? "Details" : "Selected day"}
        details={
          view === "month" || panelDetail
            ? (panelDetail ?? (
                <div className="flex flex-col gap-3">
                  <Text variant="large-strong" as="h2">
                    {parseISODate(selected).toLocaleDateString([], {
                      weekday: "long",
                      month: "long",
                      day: "numeric",
                    })}
                  </Text>
                  {selectedItems &&
                  (selectedItems.allDay.length ||
                    selectedItems.timed.length ||
                    selectedItems.todos.length) ? (
                    <AgendaList
                      entries={[
                        ...selectedItems.allDay.map(eventEntry),
                        ...selectedItems.timed.map(eventEntry),
                        ...selectedItems.todos.map(todoEntry),
                      ]}
                      displayDate={selected}
                      compactEventTimes={false}
                      now={now}
                      focusKeys={planning.data?.focusKeys ?? []}
                      onOpen={(todo) => openItem(todo.key, true)}
                      onOpenEvent={(event) => openItem(eventKey(event), true)}
                      onPin={(todo) => toggleFocus(planning, todo)}
                    />
                  ) : (
                    <Text color="tertiary">Nothing scheduled or due.</Text>
                  )}
                </div>
              ))
            : null
        }
      >
        <ScrollArea
          className="h-full"
          leading={<HistoryNav />}
          viewportClassName={cn(view === "week" && "[&>div]:h-full")}
          title="Calendar"
          actions={
            <ViewActions
              refreshing={calendar.isFetching || tasks.isFetching || reminders.isFetching}
              onRefresh={() => {
                void calendar.refetch();
                void tasks.refetch();
                void reminders.refetch();
              }}
            />
          }
        >
          <div
            className={cn(
              "flex flex-col gap-[var(--density-page-gap)] px-6 pb-8 pt-2 w-full max-w-5xl mx-auto",
              view === "week" && "h-full min-h-0",
            )}
          >
            <div
              data-calendar-controls
              className="sticky top-0 z-10 flex shrink-0 flex-wrap items-center gap-2 bg-background py-1"
            >
              <ModeSwitch value={view} onChange={onSwitch} />
              <Button size="small" onClick={() => update({ date: undefined, item: undefined })}>
                Today
              </Button>
              <Button
                size="small"
                variant="transparent"
                iconOnly
                aria-label={view === "month" ? "Previous month" : "Previous week"}
                onClick={() => shift(-1)}
              >
                <ChevronLeft />
              </Button>
              <Button
                size="small"
                variant="transparent"
                iconOnly
                aria-label={view === "month" ? "Next month" : "Next week"}
                onClick={() => shift(1)}
              >
                <ChevronRight />
              </Button>
              <Text variant="large-strong" as="h2">
                {title}
              </Text>
            </div>
            <CalendarProblem calendar={calendar} />
            {view === "month" ? (
              <MonthGrid
                dates={dates}
                month={anchor.getMonth()}
                today={today}
                selected={selected}
                byDay={byDay}
                onSelect={(date) => update({ date: date === today ? undefined : date })}
                onOpen={openItem}
              />
            ) : (
              <WeekGrid dates={dates} today={today} now={now} byDay={byDay} onOpen={openItem} />
            )}
          </div>
        </ScrollArea>
      </DetailsLayout>
      {detailView === "dialog" ? renderDetail("dialog") : null}
    </div>
  );
}

/** Says why events are missing or out of date, so a failed load never looks like a free week. */
function CalendarProblem({ calendar }: { calendar: ReturnType<typeof useCalendarRange> }) {
  const retry = (
    <Button size="small" onClick={() => void calendar.refetch()} disabled={calendar.isFetching}>
      Retry
    </Button>
  );
  if (calendar.isError)
    return (
      <Callout color="red" role="alert" actions={retry}>
        Couldn’t load your calendar: {errorMessage(calendar.error)}
      </Callout>
    );
  const data = calendar.data;
  if (!data) return null;
  if (data.state === "ok") {
    if (data.refreshError)
      return (
        <Callout color="orange" role="status" actions={retry}>
          Couldn’t refresh your calendar, so these events may be out of date.
        </Callout>
      );
    return data.coverage?.complete === false ? (
      <Callout color="orange" role="status">
        Some events in this range couldn’t be loaded.
      </Callout>
    ) : null;
  }
  return (
    <Callout
      color="orange"
      role="status"
      actions={
        <Button size="small" onClick={() => void openSettings()}>
          Settings
        </Button>
      }
    >
      {data.state === "not-connected"
        ? "Sign in with Google or allow access to your iCloud calendars in Settings to see your calendar."
        : sourceHint(data, "Google Calendar")}
    </Callout>
  );
}

// ── Month ─────────────────────────────────────────────────────────────────────────────────

function useEventColor() {
  const settings = useSettings().data;
  return (event: CalendarEventItem) =>
    event.calendarColor ?? sourceColorVar(sourceColor(settings, "calendar"));
}

function Chip({
  label,
  onOpen,
  tabIndex,
  className,
  style,
  children,
}: {
  label: string;
  onOpen: () => void;
  tabIndex?: number;
  className?: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      tabIndex={tabIndex}
      onClick={(event) => {
        event.stopPropagation();
        onOpen();
      }}
      className={cn(
        "flex h-5 w-full min-w-0 items-center gap-1 rounded px-1 text-left text-small hover:bg-list-hover focus-visible:outline-2 focus-visible:outline-accent",
        className,
      )}
      style={style}
    >
      {children}
    </button>
  );
}

function revealMonthCell(cell: HTMLElement) {
  const viewport = cell.closest<HTMLElement>("[data-radix-scroll-area-viewport]");
  if (!viewport) return;
  const bounds = viewport.getBoundingClientRect();
  const controls = viewport.querySelector<HTMLElement>("[data-calendar-controls]");
  const visibleTop = bounds.top + (controls?.getBoundingClientRect().height ?? 0) + 4;
  const cellBounds = cell.getBoundingClientRect();
  if (cellBounds.top < visibleTop || cellBounds.height > bounds.bottom - visibleTop)
    viewport.scrollTop += cellBounds.top - visibleTop;
  else if (cellBounds.bottom > bounds.bottom)
    viewport.scrollTop += cellBounds.bottom - bounds.bottom;
}

function MonthGrid({
  dates,
  month,
  today,
  selected,
  byDay,
  onSelect,
  onOpen,
}: {
  dates: string[];
  month: number;
  today: string;
  selected: string;
  byDay: Map<string, DayItems>;
  onSelect: (date: string) => void;
  onOpen: (key: string) => void;
}) {
  const settings = useSettings().data;
  const colorOf = useEventColor();
  const grid = useRef<HTMLDivElement>(null);
  const [focus, setFocus] = useState({ selected, date: selected });
  const tabDate = focus.selected === selected ? focus.date : selected;
  if (focus.selected !== selected) setFocus({ selected, date: selected });

  useLayoutEffect(() => {
    const viewport = grid.current?.closest<HTMLElement>("[data-radix-scroll-area-viewport]");
    if (!viewport) return;
    function revealSelection() {
      const cell =
        grid.current?.querySelector<HTMLElement>('[role="gridcell"]:focus-within') ??
        grid.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (cell) revealMonthCell(cell);
    }
    revealSelection();
    const observer = new ResizeObserver(revealSelection);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [selected]);
  return (
    <div ref={grid} className="overflow-hidden rounded-lg border border-separator">
      <div className="grid grid-cols-7 border-b border-separator bg-well">
        {dates.slice(0, 7).map((date) => (
          <Text key={date} variant="small" color="secondary" className="px-2 py-1 text-center">
            {parseISODate(date).toLocaleDateString([], { weekday: "short" })}
          </Text>
        ))}
      </div>
      <div role="grid" aria-label="Month">
        {Array.from({ length: dates.length / 7 }, (_, week) => (
          <div key={dates[week * 7]} role="row" className="grid grid-cols-7">
            {dates.slice(week * 7, week * 7 + 7).map((date, column) => {
              const index = week * 7 + column;
              const items = byDay.get(date)!;
              const all = [
                ...items.allDay.map((event) => ({
                  kind: "allDay" as const,
                  event,
                })),
                ...items.timed.map((event) => ({ kind: "timed" as const, event })),
                ...items.todos.map((todo) => ({ kind: "todo" as const, todo })),
              ];
              const shown = all.slice(0, MONTH_ITEMS);
              const day = parseISODate(date);
              const inMonth = day.getMonth() === month;
              const tabIndex = date === tabDate ? 0 : -1;
              return (
                <div
                  key={date}
                  role="gridcell"
                  data-month-date={date}
                  aria-label={day.toLocaleDateString([], { dateStyle: "full" })}
                  aria-selected={date === selected}
                  tabIndex={tabIndex}
                  onClick={() => onSelect(date)}
                  onFocus={() => setFocus({ selected, date })}
                  onKeyDown={(event) => {
                    if (event.target !== event.currentTarget) return;
                    if (event.key === "Enter" || event.key === " ") {
                      event.preventDefault();
                      onSelect(date);
                      return;
                    }
                    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
                    const offset = MONTH_ARROW_OFFSETS.get(event.key);
                    if (offset === undefined) return;
                    event.preventDefault();
                    const next = dates[index + offset];
                    if (!next) return;
                    const cell = grid.current?.querySelector<HTMLElement>(
                      `[data-month-date="${next}"]`,
                    );
                    cell?.focus({ preventScroll: true });
                    if (cell) revealMonthCell(cell);
                  }}
                  className={cn(
                    "@container/day flex min-h-[var(--calendar-cell)] min-w-0 cursor-default flex-col gap-0.5 p-1 outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-inset",
                    column !== 6 && "border-r border-separator",
                    index < dates.length - 7 && "border-b border-separator",
                    date === selected && "bg-accent-5",
                  )}
                >
                  <span
                    className={cn(
                      "flex size-6 items-center justify-center self-start rounded-full text-small tabular-nums",
                      date === today
                        ? "bg-accent font-semibold text-accent-contrast"
                        : inMonth
                          ? "text-primary"
                          : "text-quaternary",
                    )}
                  >
                    {day.getDate()}
                  </span>
                  {shown.map((item) => {
                    if (item.kind === "timed") {
                      const continuation = eventContinuationLabel(item.event, date);
                      const time = continuation ?? formatTimeOfDay(item.event.start);
                      return (
                        <Chip
                          key={eventKey(item.event)}
                          label={`${item.event.title}, ${time}`}
                          tabIndex={tabIndex}
                          onOpen={() => onOpen(eventKey(item.event))}
                        >
                          <span
                            aria-hidden="true"
                            className="size-2 shrink-0 rounded-full"
                            style={{ backgroundColor: colorOf(item.event) }}
                          />
                          {/* Narrow days keep the title; the time stays in the label and Week view. */}
                          <span
                            className={cn(
                              "shrink-0 tabular-nums text-secondary",
                              continuation ? "@max-[8rem]/day:hidden" : "@max-[6.5rem]/day:hidden",
                            )}
                          >
                            {continuation ?? time.replace(/:00(?=\s)/, "")}
                          </span>
                          <span className={cn("truncate", !inMonth && "text-tertiary")}>
                            {item.event.title}
                          </span>
                        </Chip>
                      );
                    }
                    return item.kind === "todo" ? (
                      <Chip
                        key={item.todo.key}
                        label={item.todo.title}
                        tabIndex={tabIndex}
                        onOpen={() => onOpen(item.todo.key)}
                      >
                        <Circle
                          aria-hidden="true"
                          className={cn(
                            "size-2.5 shrink-0",
                            COLOR_CLASS[sourceColor(settings, item.todo.source)].text,
                          )}
                        />
                        <span className={cn("truncate", !inMonth && "text-tertiary")}>
                          {item.todo.title}
                        </span>
                      </Chip>
                    ) : (
                      <Chip
                        key={eventKey(item.event)}
                        label={`${item.event.title}, all day`}
                        tabIndex={tabIndex}
                        onOpen={() => onOpen(eventKey(item.event))}
                        className="font-medium"
                        style={{
                          backgroundColor: `color-mix(in srgb, ${colorOf(item.event)} 22%, transparent)`,
                        }}
                      >
                        <span className="truncate">{item.event.title}</span>
                      </Chip>
                    );
                  })}
                  {all.length > MONTH_ITEMS ? (
                    <Text variant="small" color="secondary" className="px-1">
                      {all.length - MONTH_ITEMS} more
                    </Text>
                  ) : null}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

// ── Week ──────────────────────────────────────────────────────────────────────────────────

const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

function WeekGrid({
  dates,
  today,
  now,
  byDay,
  onOpen,
}: {
  dates: string[];
  today: string;
  now: Date;
  byDay: Map<string, DayItems>;
  onOpen: (key: string) => void;
}) {
  const settings = useSettings().data;
  const density = settings?.general.density ?? "default";
  const hourHeight = WEEK_HOUR_HEIGHT[density];
  const hourRowStyle = { height: `${hourHeight}rem` };
  const colorOf = useEventColor();
  const morningRef = useRef<HTMLDivElement>(null);
  const hoursRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (hoursRef.current && morningRef.current)
      hoursRef.current.scrollTop = Math.max(0, morningRef.current.offsetTop - 16);
  }, []);
  const nowHours = now.getHours() + now.getMinutes() / 60;
  const hasTop = dates.some(
    (date) => byDay.get(date)!.allDay.length || byDay.get(date)!.todos.length,
  );

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-separator">
      <div className="grid shrink-0 grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] overflow-y-hidden border-b border-separator bg-well pr-3 [scrollbar-gutter:stable]">
        <span />
        {dates.map((date) => (
          <div key={date} className="flex flex-wrap items-center justify-center gap-1.5 py-1.5">
            <Text variant="small" color="secondary">
              {parseISODate(date).toLocaleDateString([], { weekday: "short" })}
            </Text>
            <span
              className={cn(
                "flex size-6 items-center justify-center rounded-full text-small tabular-nums",
                date === today && "bg-accent font-semibold text-accent-contrast",
              )}
            >
              {parseISODate(date).getDate()}
            </span>
          </div>
        ))}
      </div>
      {hasTop ? (
        <div className="grid max-h-40 shrink-0 grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] overflow-y-auto border-b border-separator pr-3 [scrollbar-gutter:stable]">
          <Text variant="small" color="tertiary" className="whitespace-nowrap px-1 py-1 text-right">
            All day
          </Text>
          {dates.map((date) => {
            const items = byDay.get(date)!;
            return (
              <div
                key={date}
                className="flex min-w-0 flex-col gap-0.5 border-l border-separator p-0.5"
              >
                {items.allDay.map((event) => (
                  <Chip
                    key={eventKey(event)}
                    label={`${event.title}, all day`}
                    onOpen={() => onOpen(eventKey(event))}
                    className="font-medium"
                    style={{
                      backgroundColor: `color-mix(in srgb, ${colorOf(event)} 22%, transparent)`,
                    }}
                  >
                    <span className="truncate">{event.title}</span>
                  </Chip>
                ))}
                {items.todos.map((todo) => (
                  <Chip key={todo.key} label={todo.title} onOpen={() => onOpen(todo.key)}>
                    <Circle
                      aria-hidden="true"
                      className={cn(
                        "size-2.5 shrink-0",
                        COLOR_CLASS[sourceColor(settings, todo.source)].text,
                      )}
                    />
                    <span className="truncate">{todo.title}</span>
                  </Chip>
                ))}
              </div>
            );
          })}
        </div>
      ) : null}
      <div
        ref={hoursRef}
        data-calendar-hours
        className="min-h-0 flex-1 overflow-y-auto [scrollbar-gutter:stable]"
      >
        <div className="relative grid grid-cols-[3.5rem_repeat(7,minmax(0,1fr))] pr-3">
          <div>
            {HOURS.map((hour) => (
              <div
                key={hour}
                ref={hour === 7 ? morningRef : undefined}
                className="relative scroll-mt-16"
                style={hourRowStyle}
              >
                {hour ? (
                  <Text
                    variant="small"
                    color="tertiary"
                    data-calendar-hour-label={hour}
                    className="absolute -top-2 right-1.5 tabular-nums"
                  >
                    {new Date(2000, 0, 1, hour).toLocaleTimeString([], {
                      hour: "numeric",
                    })}
                  </Text>
                ) : null}
              </div>
            ))}
          </div>
          {dates.map((date) => (
            <div key={date} className="relative border-l border-separator">
              {HOURS.map((hour) => (
                <div key={hour} className="border-b border-separator/60" style={hourRowStyle} />
              ))}
              {layoutDay(byDay.get(date)!.timed, date, density).map(
                ({ event, continuationLabel, y, height, cardHeight, lane, lanes }) => {
                  const past = new Date(event.end) <= now;
                  const startTime = formatTimeOfDay(event.start);
                  const timeLabel =
                    continuationLabel ?? `${startTime} to ${formatTimeOfDay(event.end)}`;
                  return (
                    <button
                      key={eventKey(event)}
                      type="button"
                      onClick={() => onOpen(eventKey(event))}
                      aria-label={`${event.title}, ${timeLabel}`}
                      className="absolute overflow-hidden rounded-md border-l-[3px] px-1.5 py-0.5 text-left text-small leading-[14px] focus-visible:outline-2 focus-visible:outline-accent"
                      style={{
                        top: `${y}rem`,
                        height: `${cardHeight}rem`,
                        left: `calc(${(lane / lanes) * 100}% + 2px)`,
                        width: `calc(${100 / lanes}% - 4px)`,
                        borderLeftColor: colorOf(event),
                        backgroundColor: `color-mix(in srgb, ${colorOf(event)} ${past ? 10 : 20}%, var(--db-background))`,
                        opacity: past ? 0.7 : 1,
                      }}
                    >
                      <span className="block truncate font-medium">{event.title}</span>
                      {height >= 1 ? (
                        <span className="block truncate text-secondary tabular-nums">
                          {continuationLabel ?? startTime}
                        </span>
                      ) : null}
                    </button>
                  );
                },
              )}
              {date === today ? (
                <div
                  aria-hidden="true"
                  className="pointer-events-none absolute inset-x-0 z-10 flex items-center"
                  style={{ top: `${nowHours * hourHeight}rem` }}
                >
                  <span className="-ml-1 size-2 rounded-full bg-support-red" />
                  <span className="h-px flex-1 bg-support-red" />
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
