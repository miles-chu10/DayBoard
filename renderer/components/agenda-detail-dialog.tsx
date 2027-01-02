import { useMemo, useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
  Badge,
  Button,
  Callout,
  Checkbox,
  Dialog,
  Field,
  FieldGroup,
  Input,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  Text,
} from "@renderer/ui";
import { CalendarPlus, ExternalLink, Sparkles, Unlink } from "lucide-react";
import type {
  AgendaCreateBlockInput,
  AgendaDuplicateLink,
  AgendaTodoRef,
  CalendarEventItem,
  MailItem,
} from "@main/shared-types";

import { isAppleCalendarId } from "../../shared/apple-calendar";
import { getAvailableSlots, findRelatedTodos, findTimedTwin } from "../lib/agenda";
import { assistantProvider } from "../lib/ai-models";
import { buildRelatedContextPrompt } from "../lib/ai-prompts";
import { formatClock, formatMailDate, shortDate } from "../lib/dates";
import { mayShareGoogleData } from "../lib/google-data";
import { errorMessage, openExternal } from "../lib/ipc";
import { newEventPlace } from "../lib/new-events";
import {
  useAccounts,
  useAgendaState,
  useCalendarRange,
  useMacCalendars,
  useReminders,
  useToggleTodo,
} from "../lib/queries";
import { featureOn, sourceOn, useSettings } from "../lib/settings";
import { buildTodos, linkedGroupKeys, type Todo } from "../lib/todos";
import { useAgendaClock } from "../lib/use-agenda-clock";
import { SOURCE_META } from "../lib/sources";
import { DetailPanel } from "./detail-panel";
import { ItemEditButton } from "./item-editor";

const STOP_WORDS = new Set(["about", "and", "for", "from", "meeting", "the", "this", "with"]);

function tokens(text: string): Set<string> {
  return new Set(
    text
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLocaleLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length >= 4 && !STOP_WORDS.has(word)),
  );
}

function matchScore(subject: string, subjectTokens: Set<string>): number {
  const candidate = tokens(subject);
  return [...subjectTokens].filter((token) => candidate.has(token)).length;
}

function agendaRef(todo: Todo): AgendaTodoRef | null {
  if (todo.task)
    return { key: todo.key, source: "tasks", listId: todo.task.listId, taskId: todo.task.id };
  if (todo.reminder)
    return {
      key: todo.key,
      source: "reminders",
      identity: todo.reminder.identity,
      ref: todo.reminder.ref,
    };
  return null;
}

function localTime(date: Date): string {
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
}

function gmailUrlFromNotes(notes: string | null): string | null {
  for (const url of notes?.match(/https?:\/\/[^\s)\]}]+/gi) ?? []) {
    try {
      if (new URL(url).hostname === "mail.google.com") return url;
    } catch {
      // Ignore malformed URLs in imported notes.
    }
  }
  return null;
}

function sameLink(link: AgendaDuplicateLink, leftKey: string, rightKey: string): boolean {
  return (
    (link.leftKey === leftKey && link.rightKey === rightKey) ||
    (link.leftKey === rightKey && link.rightKey === leftKey)
  );
}

export function AgendaDetailDialog({
  todo,
  todos,
  events,
  messages,
  date: initialDate,
  now,
  presentation = "dialog",
  onClose,
}: {
  presentation?: "dialog" | "panel";
  todo: Todo;
  todos: Todo[];
  events: CalendarEventItem[];
  messages: MailItem[];
  date: string;
  now: Date;
  onClose: () => void;
}) {
  const settings = useSettings().data;
  const accounts = useAccounts().data;
  const accountEmail = accounts?.google.email;
  const navigate = useNavigate();
  const toggle = useToggleTodo();
  const agenda = useAgendaState();
  const [date, setDate] = useState(initialDate);
  const clock = useAgendaClock();
  const plannerNow = clock.getTime() >= now.getTime() ? clock : now;
  const [planning, setPlanning] = useState(false);
  const [duration, setDuration] = useState(30);
  const [selectedStart, setSelectedStart] = useState<Date | null>(null);
  const [requestId, setRequestId] = useState<string | null>(null);
  const [planningError, setPlanningError] = useState<string | null>(null);
  const todoRef = agendaRef(todo);
  const topicTokens = useMemo(() => tokens(todo.title), [todo.title]);
  const todoSourceOn = sourceOn(settings, todo.source);
  const mailOn = sourceOn(settings, "mail");
  const calendarOn = sourceOn(settings, "calendar");
  const canPlan = calendarOn && Boolean(todoRef);
  const range = useCalendarRange(date, 1, planning && canPlan);
  const newEvents = settings?.calendar.newEvents ?? "";
  const macCalendars = useMacCalendars(
    planning && canPlan && accounts?.calendar === "full-access" && isAppleCalendarId(newEvents),
  );
  const destination = accounts
    ? newEventPlace(newEvents, accounts, macCalendars.data?.calendars)
    : null;
  const assistantOn = featureOn(settings, "assistant");
  const focusKeys = agenda.data?.focusKeys ?? [];
  const groupKeys = linkedGroupKeys(agenda.data?.duplicateLinks, todo.key);
  const isFocused = groupKeys.some((key) => focusKeys.includes(key));
  const focusLimitReached = !isFocused && focusKeys.length >= 3;
  const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const gmailUrl = gmailUrlFromNotes(todo.notes);
  const mailUrl = (message: MailItem) =>
    `https://mail.google.com/mail/${accountEmail ? `?authuser=${encodeURIComponent(accountEmail)}` : ""}#all/${message.threadId}`;

  const suggestedMail = useMemo(
    () =>
      mailOn
        ? messages
            .map((message) => ({
              message,
              score: matchScore(`${message.subject} ${message.snippet}`, topicTokens),
            }))
            .filter(({ score }) => score > 0)
            .sort(
              (a, b) =>
                b.score - a.score ||
                b.message.date.localeCompare(a.message.date) ||
                a.message.id.localeCompare(b.message.id),
            )
            .slice(0, 3)
        : [],
    [mailOn, messages, topicTokens],
  );
  const suggestedEvents = useMemo(
    () =>
      calendarOn
        ? events
            .map((event) => ({ event, score: matchScore(event.title, topicTokens) }))
            .filter(({ score }) => score > 0)
            .sort(
              (a, b) =>
                b.score - a.score ||
                a.event.start.localeCompare(b.event.start) ||
                a.event.id.localeCompare(b.event.id),
            )
            .slice(0, 3)
        : [],
    [calendarOn, events, topicTokens],
  );
  const duplicateSuggestions = useMemo(() => {
    const links = agenda.data?.duplicateLinks ?? [];
    const accepted = linkedGroupKeys(links, todo.key)
      .filter((key) => key !== todo.key)
      .map((key) => ({
        key,
        candidate: todos.find((item) => item.key === key),
        accepted: true,
        link: links.find((link) => link.status === "accepted" && sameLink(link, todo.key, key)),
      }));
    const acceptedKeys = new Set(accepted.map((item) => item.key));
    const suggestions = findRelatedTodos(todo, todos)
      .filter((candidate) => !acceptedKeys.has(candidate.key))
      .map((candidate) => ({
        key: candidate.key,
        candidate,
        accepted: false,
        link: links.find((item) => sameLink(item, todo.key, candidate.key)),
      }))
      .filter(({ link }) => link?.status !== "dismissed");
    return [...accepted, ...suggestions];
  }, [agenda.data?.duplicateLinks, todo, todos]);
  // The Google Tasks API keeps only the date of a deadline, even when Google Calendar shows a time.
  const googleTimeUnknown = todo.source === "tasks" && Boolean(todo.dueDate) && !todo.dueTime;
  const reminders = useReminders();
  const timedTwin = useMemo(() => {
    const twin = googleTimeUnknown
      ? findTimedTwin(todo, buildTodos(undefined, reminders.data))
      : undefined;
    return twin
      ? {
          candidate: twin,
          accepted: linkedGroupKeys(agenda.data?.duplicateLinks, todo.key).includes(twin.key),
        }
      : undefined;
  }, [agenda.data?.duplicateLinks, googleTimeUnknown, reminders.data, todo]);
  const slots = useMemo(
    () =>
      getAvailableSlots(
        range.data?.state === "ok" ? range.data.items : [],
        date,
        duration,
        plannerNow,
      ),
    [date, duration, range.data, plannerNow],
  );
  const selectedEnd = selectedStart ? new Date(selectedStart.getTime() + duration * 60_000) : null;
  const planningAvailable =
    canPlan &&
    range.data?.state === "ok" &&
    range.data.coverage?.complete === true &&
    !range.data.refreshError &&
    !range.isPending &&
    !range.isError;
  const scheduledBlocks =
    agenda.data?.scheduledBlocks.filter((block) => block.taskKey === todo.key) ?? [];

  function selectDuration(next: string) {
    setDuration(Number(next));
    setSelectedStart(null);
    setRequestId(null);
    setPlanningError(null);
  }

  function selectSlot(start: Date) {
    setSelectedStart(start);
    setRequestId(crypto.randomUUID());
    setPlanningError(null);
  }

  async function createBlock() {
    if (!selectedStart || !selectedEnd || !todoRef || !requestId) return;
    setPlanningError(null);
    const refreshed = await range.refetch();
    const latest = refreshed.data;
    if (latest?.state !== "ok" || latest.coverage?.complete !== true || latest.refreshError) {
      const message =
        "Calendar availability is no longer complete. Refresh it and choose a time again.";
      setPlanningError(message);
      throw new Error(message);
    }
    // The backend recovers this request before checking conflicts, allowing a
    // retry after an ambiguous success even though the new block now occupies the slot.
    const input: AgendaCreateBlockInput = {
      requestId,
      task: todoRef,
      title: todo.title,
      date,
      startTime: localTime(selectedStart),
      endTime: localTime(selectedEnd),
      timeZone: timezone,
      notes: todo.notes ?? undefined,
    };
    try {
      await agenda.createBlock.mutateAsync(input);
      onClose();
    } catch (error) {
      setPlanningError(errorMessage(error));
      throw error;
    }
  }

  const assistantPrompt = (googleData: boolean) =>
    buildRelatedContextPrompt({
      todo,
      mail: suggestedMail.map(({ message }) => ({ message, url: mailUrl(message) })),
      events: suggestedEvents.map(({ event }) => event),
      googleData,
    });
  const canAsk = assistantOn && assistantPrompt(true) !== null;
  const prompt = canAsk ? assistantPrompt(mayShareGoogleData(assistantProvider(settings))) : null;

  const planUnavailable = !calendarOn
    ? "Calendar is turned off in Settings."
    : !todoRef
      ? "This task cannot be scheduled because its provider reference is unavailable."
      : null;
  const availabilityLoading = canPlan && range.isPending;
  const coverageProblem = range.isError
    ? errorMessage(range.error)
    : range.data?.state !== "ok"
      ? "Calendar availability is unavailable."
      : range.data.refreshError
        ? `Calendar refresh failed: ${range.data.refreshError}`
        : range.data.coverage?.complete !== true
          ? "Calendar availability is incomplete, so scheduling is unavailable."
          : null;

  const subtitle = `${todo.source === "tasks" ? "Google Tasks" : "Apple Reminders"} · ${todo.listTitle}`;
  const confirmDisabled = Boolean(
    planning &&
    (!selectedStart || !planningAvailable || range.isFetching || destination?.kind === null),
  );
  const body = (
    <div className="flex flex-col gap-4">
      {agenda.isError ? (
        <Callout color="orange">Focus and links are unavailable. Try reopening this item.</Callout>
      ) : null}
      <FieldGroup>
        <Field label="Due" orientation="vertical">
          <Text>
            {todo.dueDate
              ? `${shortDate(todo.dueDate)}${
                  todo.dueTime
                    ? ` · ${formatClock(todo.dueTime)}`
                    : googleTimeUnknown
                      ? " · Time not shared by Google"
                      : " · Anytime"
                }`
              : "No deadline"}
          </Text>
          {googleTimeUnknown ? (
            <Text variant="small" color="secondary">
              {timedTwin?.candidate?.dueTime
                ? `Google Tasks doesn't share task times with other apps. ${
                    timedTwin.accepted ? "The linked" : "The matching"
                  } Apple reminder is at ${formatClock(timedTwin.candidate.dueTime)}${
                    timedTwin.accepted ? "." : "; link them to show that time."
                  }`
                : "Google Tasks doesn't share task times with other apps, so a time set in Google Calendar can't show here."}
            </Text>
          ) : null}
        </Field>
        {todo.notes ? (
          <Field label="Notes" orientation="vertical">
            <Text className="whitespace-pre-wrap">{todo.notes}</Text>
          </Field>
        ) : null}
      </FieldGroup>

      <div className="flex flex-wrap gap-2">
        <ItemEditButton item={todo} onSaved={onClose} />
        <Button
          size="small"
          onClick={() => toggle.mutate(todo)}
          disabled={!todoSourceOn || toggle.isPending}
        >
          {todo.completed ? "Mark incomplete" : "Complete"}
        </Button>
        <label className="flex items-center gap-2 text-secondary text-small">
          <Checkbox
            checked={isFocused}
            disabled={focusLimitReached || !agenda.data || agenda.isPending}
            onCheckedChange={(checked) =>
              agenda.setFocus.mutate({
                focusKeys:
                  checked === true
                    ? [...focusKeys, todo.key]
                    : focusKeys.filter((key) => !groupKeys.includes(key)),
              })
            }
          />
          Focus{focusLimitReached ? " (3 focus items selected)" : ""}
        </label>
        {gmailUrl && mailOn ? (
          <Button size="small" variant="transparent" onClick={() => void openExternal(gmailUrl)}>
            <ExternalLink />
            Open linked Gmail
          </Button>
        ) : null}
        {canAsk ? (
          <Button
            size="small"
            variant="transparent"
            disabled={prompt === null}
            onClick={() => {
              if (prompt === null) return;
              const google = prompt !== assistantPrompt(false) ? true : undefined;
              void navigate({ to: "/assistant", search: { prompt, google } });
            }}
          >
            <Sparkles />
            Ask Assistant
          </Button>
        ) : null}
      </div>
      {canAsk && prompt === null ? (
        <Text variant="small" color="secondary">
          Ask Assistant isn't available for{" "}
          {todo.source === "reminders"
            ? "reminders that hold Google data and for Google Calendar items"
            : "Google Tasks and Google Calendar items"}{" "}
          with the Assistant's current model. Choose an OpenAI, Anthropic, xAI, Groq or OpenRouter
          API model in the Assistant; you add their keys in Settings → AI.
        </Text>
      ) : null}

      {duplicateSuggestions.length ? (
        <section className="flex flex-col gap-2">
          <Text variant="strong">Linked items and suggestions</Text>
          <Text variant="small" color="secondary">
            Linked items show once in your Agenda and complete together in both apps.
          </Text>
          {duplicateSuggestions.map(({ key, candidate, link, accepted }) => (
            <div
              key={key}
              className="flex min-w-0 items-center gap-2 rounded-lg bg-well px-3 py-2 @max-[22rem]/detail:flex-wrap @max-[22rem]/detail:gap-y-1"
            >
              <Badge color={accepted ? "green" : "blue"}>{accepted ? "Linked" : "Suggested"}</Badge>
              <div className="min-w-0 flex-1 flex flex-col @max-[22rem]/detail:order-first @max-[22rem]/detail:w-full @max-[22rem]/detail:flex-none">
                <Text truncate>{candidate?.title ?? "Linked item unavailable"}</Text>
                <Text variant="small" color="secondary">
                  {candidate
                    ? `${SOURCE_META[candidate.source].label} · ${candidate.listTitle}`
                    : "It may be completed, unavailable, or no longer accessible."}
                </Text>
              </div>
              {accepted && !link ? (
                <Text variant="small" color="secondary">
                  Linked through this group
                </Text>
              ) : link?.status === "accepted" ? (
                <Button
                  size="small"
                  variant="transparent"
                  disabled={agenda.isPending}
                  onClick={() =>
                    agenda.removeDuplicateLink.mutate({
                      leftKey: link.leftKey,
                      rightKey: link.rightKey,
                    })
                  }
                >
                  <Unlink />
                  Unlink
                </Button>
              ) : (
                <>
                  <Button
                    size="small"
                    disabled={agenda.isPending}
                    onClick={() =>
                      agenda.setDuplicateLink.mutate({
                        leftKey: todo.key,
                        rightKey: key,
                        status: "accepted",
                      })
                    }
                  >
                    Link
                  </Button>
                  <Button
                    size="small"
                    variant="transparent"
                    disabled={agenda.isPending}
                    onClick={() =>
                      agenda.setDuplicateLink.mutate({
                        leftKey: todo.key,
                        rightKey: key,
                        status: "dismissed",
                      })
                    }
                  >
                    Dismiss
                  </Button>
                </>
              )}
            </div>
          ))}
        </section>
      ) : null}

      {suggestedMail.length || suggestedEvents.length ? (
        <section className="flex flex-col gap-2">
          <Text variant="strong">Related context</Text>
          {suggestedMail.map(({ message }) => (
            <div
              key={message.id}
              className="flex min-w-0 items-center gap-2 @max-[22rem]/detail:flex-wrap @max-[22rem]/detail:gap-y-1"
            >
              <Badge color="blue">Suggested</Badge>
              <Text
                truncate
                className="min-w-0 flex-1 @max-[22rem]/detail:order-first @max-[22rem]/detail:w-full @max-[22rem]/detail:flex-none"
              >
                {message.subject}
              </Text>
              <Text variant="small" color="tertiary">
                {formatMailDate(message.date)}
              </Text>
              <Button
                size="small"
                variant="transparent"
                iconOnly
                aria-label={`Open email: ${message.subject}`}
                onClick={() => void openExternal(mailUrl(message))}
              >
                <ExternalLink />
              </Button>
            </div>
          ))}
          {suggestedEvents.map(({ event }) => (
            <div
              key={`${event.calendarId}:${event.id}:${event.start}`}
              className="flex min-w-0 items-center gap-2 @max-[22rem]/detail:flex-wrap @max-[22rem]/detail:gap-y-1"
            >
              <Badge color="green">Suggested</Badge>
              <Text
                truncate
                className="min-w-0 flex-1 @max-[22rem]/detail:order-first @max-[22rem]/detail:w-full @max-[22rem]/detail:flex-none"
              >
                {event.title}
              </Text>
              <Text variant="small" color="tertiary">
                {event.allDay
                  ? shortDate(event.start.slice(0, 10))
                  : formatClock(localTime(new Date(event.start)))}
              </Text>
              {event.htmlLink ? (
                <Button
                  size="small"
                  variant="transparent"
                  iconOnly
                  aria-label={`Open event: ${event.title}`}
                  onClick={() => void openExternal(event.htmlLink!)}
                >
                  <ExternalLink />
                </Button>
              ) : null}
            </div>
          ))}
        </section>
      ) : null}

      {scheduledBlocks.length ? (
        <section className="flex flex-col gap-2">
          <Text variant="strong">Calendar blocks</Text>
          <Text variant="small" color="secondary">
            Unlink keeps the event on your calendar.
          </Text>
          {scheduledBlocks.map((block) => (
            <div key={block.eventId} className="flex items-center gap-2">
              <Text className="flex-1">
                {shortDate(block.date)} · {formatClock(block.startTime)}–
                {formatClock(block.endTime)}
              </Text>
              <Button
                size="small"
                variant="transparent"
                onClick={() =>
                  agenda.removeScheduledBlock.mutate({
                    taskKey: block.taskKey,
                    eventId: block.eventId,
                  })
                }
              >
                Unlink
              </Button>
            </div>
          ))}
        </section>
      ) : null}

      <section className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <Text variant="strong" className="flex-1">
            Plan on calendar
          </Text>
          {!planning ? (
            <Button size="small" onClick={() => setPlanning(true)} disabled={!canPlan}>
              <CalendarPlus />
              Plan
            </Button>
          ) : null}
        </div>
        {!planning && planUnavailable ? (
          <Text variant="small" color="secondary">
            {planUnavailable}
          </Text>
        ) : null}
        {planning ? (
          <>
            {planUnavailable ? (
              <Callout color="orange">{planUnavailable}</Callout>
            ) : availabilityLoading ? (
              <Text variant="small" color="secondary" role="status">
                Loading calendar availability…
              </Text>
            ) : coverageProblem ? (
              <Callout color="orange">{coverageProblem}</Callout>
            ) : null}
            <Field label="Date" orientation="vertical">
              <Input
                type="date"
                aria-label="Calendar block date"
                value={date}
                onChange={(event) => {
                  if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) {
                    setDate(event.target.value);
                    setSelectedStart(null);
                    setRequestId(null);
                    setPlanningError(null);
                  }
                }}
              />
            </Field>
            <Field label="Duration" orientation="vertical">
              <Select
                value={String(duration)}
                onValueChange={selectDuration}
                disabled={!planningAvailable}
              >
                <SelectTrigger size="small">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[15, 30, 60, 90].map((minutes) => (
                    <SelectItem key={minutes} value={String(minutes)}>
                      {minutes} minutes
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {planningAvailable ? (
              <div className="flex flex-wrap gap-2">
                {slots.length ? (
                  slots.map((slot) => (
                    <Button
                      key={slot.start.toISOString()}
                      size="small"
                      variant="filled"
                      aria-pressed={selectedStart?.getTime() === slot.start.getTime()}
                      onClick={() => selectSlot(slot.start)}
                    >
                      {formatClock(localTime(slot.start))}
                    </Button>
                  ))
                ) : (
                  <Text color="tertiary">No available slots between 9 AM and 6 PM.</Text>
                )}
              </div>
            ) : null}
            {selectedStart && selectedEnd ? (
              destination?.kind === null ? (
                <Callout color="orange">{destination.problem}</Callout>
              ) : (
                <Callout color="blue">
                  Preview: creates a new block on {destination?.label ?? "your calendar"} for{" "}
                  {shortDate(date)}, {formatClock(localTime(selectedStart))}–
                  {formatClock(localTime(selectedEnd))} ({timezone}). The original task stays
                  unchanged.
                </Callout>
              )
            ) : null}
            {planningError ? <Callout color="orange">{planningError}</Callout> : null}
          </>
        ) : null}
      </section>
    </div>
  );

  if (presentation === "panel") {
    return (
      <DetailPanel
        title={todo.title}
        subtitle={subtitle}
        onClose={onClose}
        footer={
          selectedStart ? (
            <Button
              size="small"
              variant="accent"
              disabled={confirmDisabled || agenda.createBlock.isPending}
              onClick={() => void createBlock().catch(() => undefined)}
            >
              Create calendar block
            </Button>
          ) : null
        }
      >
        {body}
      </DetailPanel>
    );
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => !open && onClose()}
      size="large"
      title={todo.title}
      description={subtitle}
      confirmLabel={selectedStart ? "Create calendar block" : "Done"}
      confirmDisabled={confirmDisabled}
      hideCancel={!selectedStart}
      onConfirm={selectedStart ? createBlock : onClose}
    >
      {body}
    </Dialog>
  );
}
