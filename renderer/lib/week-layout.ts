import type { CalendarEventItem, Density } from "@main/shared-types";

import { addDays, formatTimeOfDay, parseISODate } from "./dates";

// Week grid dimensions in rem.
export const WEEK_HOUR_HEIGHT = { default: 3, compact: 2.25 };
const MIN_CARD_HEIGHT = 1.25;
const CARD_GAP = 0.125;

/** Hours on the clock face since local midnight of `dayStart`, which a DST change can't shift. */
function clockHours(time: number, dayStart: number, dayEnd: number): number {
  if (time <= dayStart) return 0;
  if (time >= dayEnd) return 24;
  const date = new Date(time);
  return date.getHours() + date.getMinutes() / 60 + date.getSeconds() / 3600;
}

/**
 * Places a day's timed events on the 24 hour-rows of the week grid, overlapping ones side by
 * side (greedy lanes per overlapping cluster). `top` and `height` are in hour-rows, read from
 * the clock rather than elapsed time, so events line up with the hour labels on the days
 * clocks change. Lanes also account for the minimum rendered card height.
 */
export function layoutDay(events: CalendarEventItem[], date: string, density: Density = "default") {
  const dayStart = parseISODate(date).getTime();
  const dayEnd = parseISODate(addDays(date, 1)).getTime();
  const hourHeight = WEEK_HOUR_HEIGHT[density];
  const items = events
    .map((event) => {
      const eventStart = new Date(event.start).getTime();
      const eventEnd = new Date(event.end).getTime();
      const start = Math.max(eventStart, dayStart);
      const end = Math.min(Math.max(eventEnd, start + 15 * 60_000), dayEnd);
      const continuationLabel =
        eventStart < dayStart
          ? eventEnd > dayEnd
            ? "Continues"
            : `Until ${formatTimeOfDay(event.end)}`
          : undefined;
      const top = clockHours(start, dayStart, dayEnd);
      const endHour = clockHours(end, dayStart, dayEnd);
      // An event inside the hour a clock change skips or repeats still gets a visible height.
      const height = Math.min(Math.max(endHour - top, 0.25), 24 - top);
      const y = top * hourHeight;
      const cardHeight = Math.max(height * hourHeight - CARD_GAP, MIN_CARD_HEIGHT);
      const bottom = Math.max(endHour * hourHeight, y + cardHeight);
      return { event, continuationLabel, top, height, cardHeight, y, bottom, lane: 0, lanes: 1 };
    })
    .sort((a, b) => a.y - b.y || b.bottom - a.bottom);
  let cluster: typeof items = [];
  let clusterEnd = 0;
  const flush = () => {
    const lanes = Math.max(1, ...cluster.map((item) => item.lane + 1));
    for (const item of cluster) item.lanes = lanes;
    cluster = [];
  };
  for (const item of items) {
    if (cluster.length && item.y >= clusterEnd) flush();
    const taken = new Set(
      cluster.filter((other) => other.bottom > item.y).map((other) => other.lane),
    );
    while (taken.has(item.lane)) item.lane++;
    cluster.push(item);
    clusterEnd = Math.max(clusterEnd, item.bottom);
  }
  flush();
  return items;
}
