import type { AccountsStatus, MacCalendarInfo } from "@main/shared-types";

import { newEventDestination } from "../../shared/apple-calendar";

/** Where new events go, named for the person, or why they can't be added. */
export type NewEventPlace =
  | { kind: "google" | "apple"; label: string }
  | { kind: null; problem: string };

/**
 * Names the "New events go to" setting's current destination. `calendars` are the Mac's calendars,
 * undefined while they load.
 */
export function newEventPlace(
  choice: string,
  accounts: Pick<AccountsStatus, "google" | "calendar">,
  calendars: readonly MacCalendarInfo[] | undefined,
): NewEventPlace {
  try {
    const destination = newEventDestination(choice, accounts.google.connected, accounts.calendar);
    if (destination.kind === "google")
      return { kind: "google", label: "your primary Google Calendar" };
    if (!destination.calendarId)
      return { kind: "apple", label: "the Calendar app's default calendar" };
    if (!calendars) return { kind: "apple", label: "your chosen iCloud calendar" };
    const calendar = calendars.find((candidate) => candidate.id === destination.calendarId);
    if (!calendar?.writable)
      return {
        kind: null,
        problem:
          "The calendar chosen for new events is no longer available. Choose another in Settings → Sources.",
      };
    return { kind: "apple", label: `your “${calendar.name}” calendar` };
  } catch (error) {
    return { kind: null, problem: error instanceof Error ? error.message : String(error) };
  }
}
