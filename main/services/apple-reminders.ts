import { logger, reminders, systemPreferences } from "../platform/index.js";

import type {
  CreateReminderInput,
  ItemListInfo,
  ReminderItem,
  RemindersAccess,
} from "../shared-types.js";
import { unconfirmedTitle } from "../../shared/ai-google-data.js";
import type { UpdateReminderInput } from "../../shared/item-edits.js";
import { NoReplyError } from "../platform/no-reply-error.js";
import { addGoogleReminders, readGoogleReminders } from "./list-sync-store.js";

type NativeReminder = Awaited<ReturnType<typeof reminders.getReminders>>["reminders"][number];
const knownIdentities = new Map<string, { identity: string; seenAt: number }>();
const IDENTITY_LIMIT = 2_000;
const IDENTITY_TTL_MS = 24 * 60 * 60 * 1000;

function knownIdentity(ref: string): string | undefined {
  const entry = knownIdentities.get(ref);
  if (entry && Date.now() - entry.seenAt > IDENTITY_TTL_MS) {
    knownIdentities.delete(ref);
    return undefined;
  }
  return entry?.identity;
}

function rememberIdentity(ref: string, identity: string): void {
  knownIdentities.delete(ref);
  knownIdentities.set(ref, { identity, seenAt: Date.now() });
  while (knownIdentities.size > IDENTITY_LIMIT) {
    knownIdentities.delete(knownIdentities.keys().next().value!);
  }
}

export function clearReminderIdentities(): void {
  knownIdentities.clear();
}

function stableIdentity(reminder: NativeReminder): string {
  // JSON encoding preserves both tuple boundaries, unlike delimiter joining.
  return reminder.externalId
    ? JSON.stringify([reminder.calendarId, reminder.externalId])
    : reminder.ref.value;
}

function idsOf(reminder: NativeReminder): string[] {
  return [reminder.ref.value, ...(reminder.externalId ? [reminder.externalId] : [])];
}

/** Records reminders that hold Google data. If that fails they still count, and go out later. */
async function recordGoogleReminders(ids: string[]): Promise<void> {
  await addGoogleReminders(ids).catch((error) =>
    logger.warn("reminders", "Could not record a reminder that holds Google data", error),
  );
}

/**
 * Which of these reminders hold Google data. A reminder is recognized by its ref, its external ID,
 * the ref it had before a change or its `unconfirmedTitle`, and any ID not recorded yet is added.
 * When the record can't be read, every reminder counts; when it was lost, every one created before
 * that does.
 */
async function googleReminders(
  found: NativeReminder[],
  previousRef?: string,
): Promise<ReadonlySet<NativeReminder>> {
  let recorded: ReadonlySet<string>;
  let lostAt: number | null;
  try {
    ({ ids: recorded, lostAt } = await readGoogleReminders());
  } catch (error) {
    logger.warn("reminders", "Could not read which reminders hold Google data", error);
    return new Set(found);
  }
  if (!recorded.size && lostAt === null) return new Set();
  const followed = previousRef !== undefined && recorded.has(previousRef);
  const fromGoogle = new Set<NativeReminder>();
  const unrecorded: string[] = [];
  for (const reminder of found) {
    const ids = idsOf(reminder);
    const known =
      followed || [...ids, unconfirmedTitle(reminder.title)].some((id) => recorded.has(id));
    // An unknown creation date fails the comparison and counts too.
    const before = lostAt !== null && !(Date.parse(reminder.creationDate ?? "") > lostAt);
    if (!known && !before) continue;
    fromGoogle.add(reminder);
    if (known) unrecorded.push(...ids.filter((id) => !recorded.has(id)));
  }
  if (unrecorded.length) await recordGoogleReminders(unrecorded);
  return fromGoogle;
}

function toItem(
  reminder: NativeReminder,
  listTitles: Map<string, string>,
  identity = stableIdentity(reminder),
  fromGoogle?: ReadonlySet<NativeReminder>,
): ReminderItem {
  let dueDate: string | null = null;
  let dueTime: string | null = null;
  if (reminder.due?.kind === "date") {
    dueDate = reminder.due.date.slice(0, 10);
  } else if (reminder.due?.kind === "date-time") {
    dueDate = reminder.due.dateTime.slice(0, 10);
    dueTime = reminder.due.dateTime.slice(11, 16) || null;
  }
  return {
    identity,
    ref: reminder.ref.value,
    listId: reminder.calendarId,
    listTitle: listTitles.get(reminder.calendarId) ?? "Reminders",
    title: reminder.title.trim() || "(Untitled)",
    notes: reminder.notes?.trim() || null,
    dueDate,
    dueTime,
    priority: reminder.priority,
    completed: reminder.isCompleted,
    completedAt: reminder.completionDate,
    recurring: reminder.recurrenceRules.length > 0,
    ...(fromGoogle?.has(reminder) ? { googleData: true } : {}),
  };
}

export function getRemindersAccess(): Promise<RemindersAccess> {
  return reminders.status();
}

export async function requestRemindersAccess(): Promise<RemindersAccess> {
  const status = await reminders.status();
  return status === "not-determined" ? reminders.requestAccess() : status;
}

export async function openRemindersPrivacySettings(): Promise<void> {
  await systemPreferences.openPrivacySettings("reminders");
}

async function listWith(options: {
  completed: boolean;
  limit: number;
  calendarId?: string;
  completedSince?: number;
}): Promise<{ items: ReminderItem[]; complete: boolean }> {
  const [calendars, page] = await Promise.all([
    reminders.getCalendars(),
    reminders.getReminders(options),
  ]);
  const titles = new Map(calendars.map((calendar) => [calendar.id, calendar.title]));
  const fromGoogle = await googleReminders(page.reminders);
  const items = page.reminders.map((reminder) =>
    toItem(reminder, titles, stableIdentity(reminder), fromGoogle),
  );
  const identityCounts = new Map<string, number>();
  for (const item of items)
    identityCounts.set(item.identity, (identityCounts.get(item.identity) ?? 0) + 1);
  // A provider identity collision is ambiguous. Retain each current opaque ref
  // instead of merging/migrating unrelated reminders.
  const resolvedItems = items.map((item) => {
    const known = knownIdentity(item.ref);
    const resolved =
      known && known === item.identity && (identityCounts.get(item.identity) ?? 0) === 1
        ? { ...item, identity: known }
        : !page.truncated && (identityCounts.get(item.identity) ?? 0) === 1
          ? item
          : { ...item, identity: item.ref };
    rememberIdentity(resolved.ref, resolved.identity);
    return resolved;
  });
  return { items: resolvedItems, complete: !page.truncated };
}

export async function listReminderLists(): Promise<ItemListInfo[]> {
  const calendars = await reminders.getCalendars();
  return calendars
    .filter((calendar) => calendar.entityTypes.includes("reminder"))
    .map((calendar) => ({ id: calendar.id, title: calendar.title, color: calendar.color }));
}

export function listReminders(): Promise<ReminderItem[]> {
  return listWith({ completed: false, limit: 200 }).then((page) => page.items);
}

export async function listCompletedReminders(since: Date): Promise<ReminderItem[]> {
  const { items } = await listWith({ completed: true, limit: 400 });
  return items.filter((item) => item.completedAt && new Date(item.completedAt) >= since);
}

export async function listRemindersInList(
  calendarId: string,
  since: Date,
): Promise<{ items: ReminderItem[]; complete: boolean }> {
  const [open, done] = await Promise.all([
    listWith({ calendarId, completed: false, limit: 200 }),
    listWith({ calendarId, completed: true, limit: 400, completedSince: since.getTime() }),
  ]);
  return {
    items: [
      ...open.items,
      ...done.items.filter((item) => item.completedAt && new Date(item.completedAt) >= since),
    ],
    complete: open.complete && done.complete,
  };
}

export async function setReminderCompleted(ref: string, completed: boolean): Promise<ReminderItem> {
  // Read display metadata before the write. If it fails, no mutation has been
  // attempted; after a successful mutation we always return its canonical ref.
  const calendars = await reminders.getCalendars();
  const previousIdentity = knownIdentity(ref);
  const updated = await reminders.updateReminder({ value: ref }, { isCompleted: completed });
  // Keep a provider identity whose uniqueness was established by the source list.
  // A ref-only identity follows the exact replacement lineage instead.
  const identity =
    previousIdentity && previousIdentity !== ref && stableIdentity(updated) === previousIdentity
      ? previousIdentity
      : updated.ref.value;
  rememberIdentity(updated.ref.value, identity);
  return toItem(
    updated,
    new Map(calendars.map((calendar) => [calendar.id, calendar.title])),
    identity,
    await googleReminders([updated], ref),
  );
}

function mutationIdentity(ref: string, updated: NativeReminder): string {
  const previousIdentity = knownIdentity(ref);
  const identity =
    previousIdentity && previousIdentity !== ref && stableIdentity(updated) === previousIdentity
      ? previousIdentity
      : updated.ref.value;
  rememberIdentity(updated.ref.value, identity);
  return identity;
}

/** Updates one non-recurring reminder and returns EventKit's current canonical reference. */
export async function updateReminder(input: UpdateReminderInput): Promise<ReminderItem> {
  const [calendars, current] = await Promise.all([
    reminders.getCalendars(),
    reminders.getReminder({ value: input.ref }),
  ]);
  // The public SDK does not expose an occurrence-specific edit/delete operation.
  // Refusing a series prevents a request for one visible occurrence from changing every occurrence.
  if (current.recurrenceRules.length) {
    throw new Error(
      "Apple Reminders does not expose a safe one-occurrence edit here. Edit this recurring reminder in Apple Reminders.",
    );
  }
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const date = input.dueChanged ? input.dueDate : null;
  const due = !date
    ? {}
    : input.keepDueTime
      ? { dueDate: date }
      : {
          due: input.dueTime
            ? { kind: "date-time" as const, dateTime: `${date}T${input.dueTime}:00`, timeZone }
            : { kind: "date" as const, date },
        };
  const patch = {
    title: input.title,
    priority: input.priority,
    ...(input.notes ? { notes: input.notes } : {}),
    ...due,
    clearFields: [
      ...(input.notes === "" ? ["notes" as const] : []),
      ...(input.dueChanged && !input.dueDate ? ["due" as const] : []),
    ],
  };
  const updated = await reminders.updateReminder({ value: input.ref }, patch);
  return toItem(
    updated,
    new Map(calendars.map((calendar) => [calendar.id, calendar.title])),
    mutationIdentity(input.ref, updated),
    await googleReminders([updated], input.ref),
  );
}

/** Deletes one non-recurring reminder. The SDK has no safe occurrence-only delete API for a series. */
export async function deleteReminder(ref: string): Promise<void> {
  const current = await reminders.getReminder({ value: ref });
  if (current.recurrenceRules.length) {
    throw new Error(
      "Apple Reminders does not expose a safe one-occurrence delete here. Delete this recurring reminder in Apple Reminders.",
    );
  }
  await reminders.deleteReminder({ value: ref });
}

/** Checks that a reminder still exists. Returns whether it holds Google data. */
export async function getReminder(ref: string): Promise<{ googleData: boolean }> {
  const reminder = await reminders.getReminder({ value: ref });
  return { googleData: (await googleReminders([reminder], ref)).has(reminder) };
}

/** Resolves a previously observed sync ref without matching by title or searching other lists. */
export async function getReminderInList(
  ref: string,
  listId: string,
  identity: string,
): Promise<ReminderItem> {
  const reminder = await reminders.getReminder({ value: ref });
  if (
    reminder.calendarId !== listId ||
    (identity !== reminder.ref.value && identity !== stableIdentity(reminder)) ||
    reminder.recurrenceRules.length
  ) {
    throw new Error("The original reminder could not be verified in the selected list.");
  }
  rememberIdentity(reminder.ref.value, identity);
  return toItem(reminder, new Map(), identity);
}

async function createNativeReminder(input: CreateReminderInput): Promise<NativeReminder> {
  const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  const created = await reminders
    .createReminder({
      title: input.title,
      calendarId: input.listId || undefined,
      notes: input.notes || undefined,
      due: input.dueDate
        ? input.dueTime
          ? { kind: "date-time", dateTime: `${input.dueDate}T${input.dueTime}:00`, timeZone }
          : { kind: "date", date: input.dueDate }
        : undefined,
    })
    .catch(async (error) => {
      // Without a reply, Reminders may have saved it.
      if (input.googleData && error instanceof NoReplyError)
        await recordGoogleReminders([unconfirmedTitle(input.title)]);
      throw error;
    });
  if (input.googleData) await recordGoogleReminders(idsOf(created));
  return created;
}

/** Returns the new reminder's reference, so Quick Capture can undo exactly this reminder. */
export async function createReminder(input: CreateReminderInput): Promise<{ ref: string }> {
  const created = await createNativeReminder(input);
  return { ref: created.ref.value };
}

/** Creates a reminder and returns it as DayBoard lists it, so a sync can pair it at once. */
export async function createReminderItem(input: CreateReminderInput): Promise<ReminderItem> {
  // The helper returns the saved record. Do not make a follow-up read part of create success.
  const calendars = await reminders.getCalendars();
  const created = await createNativeReminder(input);
  // Use the exact ref until a list read can establish that the external ID is unique.
  const identity = created.ref.value;
  rememberIdentity(created.ref.value, identity);
  return toItem(
    created,
    new Map(calendars.map((calendar) => [calendar.id, calendar.title])),
    identity,
  );
}
