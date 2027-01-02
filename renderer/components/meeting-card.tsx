import type { ReactNode } from "react";
import { Button, Callout, Markdown, Status, Text, cn } from "@renderer/ui";
import { Sparkles, Video } from "lucide-react";
import type { CalendarEventItem } from "@main/shared-types";

import { justEnded, pickUpNext, startLabel, type UpNext } from "@shared/meetings";
import { eventTimeRange, todayISO } from "../lib/dates";
import { openExternal } from "../lib/ipc";
import { useMeetingPrep } from "../lib/meeting-prep";
import { useCalendarRange } from "../lib/queries";
import { featureOn, sourceOn, useSettings } from "../lib/settings";
import { useAgendaClock } from "../lib/use-agenda-clock";
import { MeetingNotes } from "./meeting-notes";

type MeetingSurface = "home" | "agenda" | "menubar";

const attendeeCount = (people: number) =>
  `${people} ${people === 1 ? "other attendee" : "other attendees"}`;

function UpNextMeeting({
  upNext,
  surface,
  labelled,
}: {
  upNext: UpNext<CalendarEventItem>;
  surface: MeetingSurface;
  labelled: boolean;
}) {
  const settings = useSettings().data;
  const { event, joinUrl } = upNext;
  const prep = useMeetingPrep(event);
  const prepOn = featureOn(settings, "meetingPrep");
  const people = prep.attendees.length;
  // The Agenda keeps this to one row, so the day's list starts near the top.
  const row = surface === "agenda";

  const prepare =
    !prepOn || prep.unavailable ? null : prep.ai.isRunning ? (
      <Button size="small" onClick={prep.ai.stop}>
        Stop
      </Button>
    ) : (
      <Button size="small" onClick={prep.generate} disabled={!prep.relatedReady}>
        <Sparkles />
        {prep.stored ? "Prepare Again" : "Prepare"}
      </Button>
    );
  const unavailable =
    prepOn && prep.unavailable ? (
      <Text as="p" variant="small" color="tertiary">
        {prep.unavailable}
      </Text>
    ) : null;
  const notes = prepOn ? (
    <>
      {prep.ai.message ? <Callout color="orange">{prep.ai.message}</Callout> : null}
      {prep.text ? (
        <div
          className={cn(
            "overflow-hidden text-small",
            surface === "menubar" ? "max-h-24" : "max-h-48",
          )}
        >
          <Markdown isStreaming={prep.ai.isRunning}>{prep.text}</Markdown>
        </div>
      ) : prep.ai.isRunning ? (
        <Status variant="loading">Preparing your notes…</Status>
      ) : null}
    </>
  ) : null;

  return (
    <section
      aria-label={labelled ? "Up next meeting" : undefined}
      className={cn(
        "flex flex-col gap-2 rounded-lg border border-separator bg-well px-3",
        row ? "py-2" : "py-2.5",
      )}
    >
      <div className={cn("flex gap-3", row ? "flex-wrap items-center gap-y-2" : "items-start")}>
        <div className={cn("flex-1", row ? "min-w-48" : "min-w-0")}>
          <Text as="p" variant="small" color={upNext.phase === "later" ? "secondary" : "accent"}>
            {startLabel(upNext)} · {eventTimeRange(event)}
            {row && people ? ` · ${attendeeCount(people)}` : ""}
          </Text>
          <Text as="p" variant="regular" className="font-semibold" truncate>
            {event.title}
          </Text>
          {!row && people ? (
            <Text as="p" variant="small" color="tertiary">
              {attendeeCount(people)}
            </Text>
          ) : null}
        </div>
        {row ? prepare : null}
        {joinUrl ? (
          <Button size="small" variant="accent" onClick={() => void openExternal(joinUrl)}>
            <Video />
            Join
          </Button>
        ) : null}
      </div>
      {row ? (
        <>
          {notes}
          {unavailable}
        </>
      ) : prepOn ? (
        <div className="flex flex-col gap-1.5">
          {notes}
          <div>{unavailable ?? prepare}</div>
        </div>
      ) : null}
    </section>
  );
}

/** The next meeting with its join link and prep, and the one that just ended, when switched on. */
export function MeetingCard({
  surface,
  show = "both",
  emptyState = null,
  labelled = true,
}: {
  surface: MeetingSurface;
  /** The Agenda places the two apart: the next meeting above the day's list, the other below. */
  show?: "both" | "next" | "ended";
  emptyState?: ReactNode;
  /** False inside a card that already names the region, so it isn't announced twice. */
  labelled?: boolean;
}) {
  const settings = useSettings().data;
  const now = useAgendaClock();
  const calendar = useCalendarRange(todayISO(), 2);
  if (!settings || !sourceOn(settings, "calendar")) return emptyState;
  const events = calendar.data?.state === "ok" ? calendar.data.items : [];
  const { meetings } = settings.system;
  const upNext = meetings.upNext && show !== "ended" ? pickUpNext(events, now) : null;
  const ended = meetings.notesImport && show !== "next" ? justEnded(events, now) : null;
  if (!upNext && !ended) return emptyState;
  return (
    <>
      {upNext ? (
        <UpNextMeeting
          key={`${upNext.event.calendarId}/${upNext.event.id}`}
          upNext={upNext}
          surface={surface}
          labelled={labelled}
        />
      ) : null}
      {ended ? (
        <section
          aria-label="Meeting that just ended"
          className="flex flex-col gap-1.5 rounded-lg border border-separator px-3 py-2.5"
        >
          <Text as="p" variant="small" color="secondary">
            Just ended · {eventTimeRange(ended)}
          </Text>
          <Text as="p" variant="regular" className="font-semibold" truncate>
            {ended.title}
          </Text>
          <MeetingNotes event={ended} compact={surface === "menubar"} />
        </section>
      ) : null}
    </>
  );
}
