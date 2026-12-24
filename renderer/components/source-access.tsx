import { Button } from "@renderer/ui";
import type { RemindersAccess } from "@main/shared-types";

import { invoke } from "../lib/ipc";
import { useRequestCalendarAccess, useRequestRemindersAccess } from "../lib/queries";

/**
 * The one button that moves a macOS permission along: the system prompt while it has never been
 * asked, System Settings once it was turned down. Nothing when access is already allowed.
 */
function AccessButton({
  access,
  pending,
  onRequest,
  settingsChannel,
}: {
  access: RemindersAccess;
  pending: boolean;
  onRequest: () => void;
  settingsChannel: "reminders:openSettings" | "calendar:openSettings";
}) {
  if (access === "full-access") return null;
  return access === "not-determined" ? (
    <Button size="small" onClick={onRequest} disabled={pending}>
      Allow Access
    </Button>
  ) : (
    <Button size="small" onClick={() => void invoke(settingsChannel)}>
      Open Privacy Settings
    </Button>
  );
}

export function RemindersAccessButton({ access }: { access: RemindersAccess }) {
  const request = useRequestRemindersAccess();
  return (
    <AccessButton
      access={access}
      pending={request.isPending}
      onRequest={() => request.mutate()}
      settingsChannel="reminders:openSettings"
    />
  );
}

export function CalendarAccessButton({ access }: { access: RemindersAccess }) {
  const request = useRequestCalendarAccess();
  return (
    <AccessButton
      access={access}
      pending={request.isPending}
      onRequest={() => request.mutate()}
      settingsChannel="calendar:openSettings"
    />
  );
}

/** Why a source that isn't allowed yet is worth one click, or where to turn it back on. */
export function remindersAccessHint(access: RemindersAccess): string {
  return access === "denied" || access === "restricted"
    ? "Turn on access in System Settings → Privacy & Security → Reminders."
    : "Your lists from the Reminders app. One click: macOS asks once.";
}

export function calendarAccessHint(access: RemindersAccess): string {
  return access === "denied" || access === "restricted"
    ? "Turn on full access in System Settings → Privacy & Security → Calendars."
    : "Your iCloud calendars and any others in the Calendar app. One click: macOS asks once.";
}
