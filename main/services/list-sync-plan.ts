/**
 * Two-way sync between one Apple Reminders list and one Google Tasks list. Electron-free: this
 * module only decides what to write; `handlers/list-sync.ts` reads the providers and applies it.
 *
 * Each synced pair keeps the last state DayBoard saw on each side. A field that changed on one
 * side since then is copied to the other; when both changed, the Apple reminder wins. Deleting
 * an item never deletes its partner. Recurring reminders are left out, because a series can't
 * be represented as one Google task.
 */

import type { AgendaDuplicateLink, ReminderItem, TaskItem } from "../shared-types.js";
import { reminderAgendaKey } from "../../shared/agenda-identities.js";

export interface SyncSide {
  completed: boolean;
  title: string;
  /** YYYY-MM-DD; dates only, because Google Tasks keeps no time. */
  due: string | null;
}

export interface SyncPair {
  taskKey: string;
  reminderKey: string;
  task: SyncSide;
  reminder: SyncSide;
  pendingLink?: true;
  /** Paired from a link the user made, so dropping the pair keeps that link. */
  userLink?: true;
  deferredReopen?: { reminderRef: string; reminderListId: string };
}

export interface ListSyncState {
  pairs: SyncPair[];
  /** Items the user unlinked from their partner. They are never copied again. */
  retired: string[];
}

export interface TaskWrite {
  completed?: boolean;
  title?: string;
  due?: string | null;
}

export interface ReminderWrite {
  completed?: boolean;
  title?: string;
  /** A new due date; the reminder keeps its time of day when it has one. */
  dueDate?: string | null;
}

export type SyncAction =
  /** Already the same item on both sides (linked by the user or matched by title and date). */
  | { kind: "adopt"; task: TaskItem; reminder: ReminderItem; userLink?: true }
  | { kind: "copyToTasks"; reminder: ReminderItem }
  | { kind: "copyToReminders"; task: TaskItem }
  | {
      kind: "deferReopen";
      pair: SyncPair;
      reminder: ReminderItem;
      destination: "tasks" | "reminders";
    }
  | {
      kind: "update";
      pair: SyncPair;
      task: TaskItem;
      reminder: ReminderItem;
      taskWrite: TaskWrite;
      reminderWrite: ReminderWrite;
    }
  | { kind: "retire"; pair: SyncPair };

export const MAX_COPIES_PER_RUN = 20;
/** Open items DayBoard reads from one list (Google Tasks and Reminders alike). */
export const OPEN_ITEMS_PER_LIST_CAP = 200;

export function taskKey(task: Pick<TaskItem, "listId" | "id">): string {
  return `task:${task.listId}:${task.id}`;
}

export function taskSide(task: TaskItem): SyncSide {
  return { completed: task.completed, title: task.title, due: task.due };
}

export function reminderSide(reminder: ReminderItem): SyncSide {
  return { completed: reminder.completed, title: reminder.title, due: reminder.dueDate };
}

function sameSide(a: SyncSide, b: SyncSide): boolean {
  return a.completed === b.completed && a.title === b.title && a.due === b.due;
}

/** Title match used to find an item that already exists on the other side. */
export function matchTitle(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, " ");
}

function linked(links: readonly AgendaDuplicateLink[], a: string, b: string): boolean {
  const [leftKey, rightKey] = [a, b].sort();
  return links.some(
    (link) => link.status === "accepted" && link.leftKey === leftKey && link.rightKey === rightKey,
  );
}

function dismissed(links: readonly AgendaDuplicateLink[], a: string, b: string): boolean {
  const [leftKey, rightKey] = [a, b].sort();
  return links.some(
    (link) => link.status === "dismissed" && link.leftKey === leftKey && link.rightKey === rightKey,
  );
}

export function canSyncPair(links: readonly AgendaDuplicateLink[], pair: SyncPair): boolean {
  return (
    linked(links, pair.taskKey, pair.reminderKey) ||
    (pair.pendingLink === true && !dismissed(links, pair.taskKey, pair.reminderKey))
  );
}

/**
 * One field: copy whichever side changed since the last sync; when both changed to different
 * values the reminder wins. Returns the value both sides should end with.
 */
function merge<T>(
  taskNow: T,
  taskThen: T,
  reminderNow: T,
  reminderThen: T,
): { value: T; toTask: boolean; toReminder: boolean } {
  if (taskNow === reminderNow) return { value: taskNow, toTask: false, toReminder: false };
  const taskChanged = taskNow !== taskThen;
  const reminderChanged = reminderNow !== reminderThen;
  if (taskChanged && !reminderChanged) return { value: taskNow, toTask: false, toReminder: true };
  if (reminderChanged) return { value: reminderNow, toTask: true, toReminder: false };
  // Neither changed but they differ: they were adopted different. Leave them be.
  return { value: taskNow, toTask: false, toReminder: false };
}

export function planPairUpdate(
  pair: SyncPair,
  task: TaskItem,
  reminder: ReminderItem,
): { taskWrite: TaskWrite; reminderWrite: ReminderWrite } | null {
  const taskNow = taskSide(task);
  const reminderNow = reminderSide(reminder);
  if (sameSide(taskNow, pair.task) && sameSide(reminderNow, pair.reminder)) return null;
  const taskWrite: TaskWrite = {};
  const reminderWrite: ReminderWrite = {};
  const completed = merge(
    taskNow.completed,
    pair.task.completed,
    reminderNow.completed,
    pair.reminder.completed,
  );
  if (completed.toTask) taskWrite.completed = completed.value;
  if (completed.toReminder) reminderWrite.completed = completed.value;
  // Edits sync whether or not the item is finished, so renaming an item as you finish it, or
  // while it is finished, still reaches the other side and survives a later reopen.
  const title = merge(taskNow.title, pair.task.title, reminderNow.title, pair.reminder.title);
  if (title.toTask) taskWrite.title = title.value;
  if (title.toReminder) reminderWrite.title = title.value;
  const due = merge(taskNow.due, pair.task.due, reminderNow.due, pair.reminder.due);
  if (due.toTask) taskWrite.due = due.value;
  if (due.toReminder) reminderWrite.dueDate = due.value;
  return { taskWrite, reminderWrite };
}

/** The list and external ID a reminder key names, when it isn't just a transport ref. */
function stableReminderKey(reminderKey: string): { listId: string; externalId: string } | null {
  try {
    const identity: unknown = JSON.parse(reminderKey.slice("reminder:".length));
    return Array.isArray(identity) &&
      typeof identity[0] === "string" &&
      typeof identity[1] === "string"
      ? { listId: identity[0], externalId: identity[1] }
      : null;
  } catch {
    return null;
  }
}

/** The ID a reminder key holds: its external ID, which survives a move to another list, or its ref. */
function reminderIdOfKey(reminderKey: string): string {
  return stableReminderKey(reminderKey)?.externalId ?? reminderKey.slice("reminder:".length);
}

/** Every ID a reminder is known by here, so it can be recognized by any one of them later. */
export function reminderIds(reminder: Pick<ReminderItem, "identity" | "ref">): string[] {
  return [...new Set([reminder.ref, reminderIdOfKey(reminderAgendaKey(reminder))])];
}

/**
 * Reminders paired before DayBoard recorded which ones hold a Google task's data. A pair doesn't
 * say which side came first, so all of them count.
 */
export function pairedReminderIds(states: readonly ListSyncState[]): string[] {
  return states
    .flatMap((state) => [...state.pairs.map((pair) => pair.reminderKey), ...state.retired])
    .filter((key) => key.startsWith("reminder:"))
    .map(reminderIdOfKey);
}

/**
 * Whether a pair belongs to the lists chosen now. A pair left from another list is dropped, so
 * its items can be copied to the new list instead of counting as already synced.
 */
export function pairInLists(
  pair: Pick<SyncPair, "taskKey" | "reminderKey">,
  lists: { taskListId: string; reminderListId: string },
): boolean {
  if (!pair.taskKey.startsWith(`task:${lists.taskListId}:`)) return false;
  const stable = stableReminderKey(pair.reminderKey);
  return stable === null || stable.listId === lists.reminderListId;
}

/**
 * Whether sync made a pair's Agenda link, so the link goes when the pair is dropped. Pairs saved
 * by 1.3.20 and 1.3.21 don't record a link the user made. Sync itself only pairs items whose
 * title and due date match and then keeps them matching, so sides that differ mean the user
 * linked them.
 */
export function pairLinkMadeBySync(pair: SyncPair): boolean {
  if (pair.userLink) return false;
  return (
    matchTitle(pair.task.title) === matchTitle(pair.reminder.title) &&
    pair.task.due === pair.reminder.due
  );
}

/**
 * Apple can hand out a reminder under its transport ref before its stable identity is known.
 * When a listed reminder shows that a pair still uses the ref form, move the pair to the
 * identity form, as the Agenda does for its links.
 */
export function rekeyPairs(state: ListSyncState, reminders: readonly ReminderItem[]): boolean {
  let changed = false;
  for (const reminder of reminders) {
    const legacy = `reminder:${reminder.ref}`;
    const current = reminderAgendaKey(reminder);
    if (legacy === current) continue;
    if (state.pairs.some((pair) => pair.reminderKey === current)) continue;
    for (const pair of state.pairs) {
      if (pair.reminderKey !== legacy) continue;
      pair.reminderKey = current;
      changed = true;
    }
  }
  return changed;
}

/** The snapshot a pair records once its writes landed. */
export function syncedPair(
  pair: Pick<SyncPair, "taskKey" | "reminderKey">,
  task: TaskItem,
  reminder: ReminderItem,
  taskWrite: TaskWrite = {},
  reminderWrite: ReminderWrite = {},
): SyncPair {
  const taskNow = taskSide(task);
  const reminderNow = reminderSide(reminder);
  return {
    taskKey: pair.taskKey,
    reminderKey: pair.reminderKey,
    task: {
      completed: taskWrite.completed ?? taskNow.completed,
      title: taskWrite.title ?? taskNow.title,
      due: taskWrite.due !== undefined ? taskWrite.due : taskNow.due,
    },
    reminder: {
      completed: reminderWrite.completed ?? reminderNow.completed,
      title: reminderWrite.title ?? reminderNow.title,
      due: reminderWrite.dueDate !== undefined ? reminderWrite.dueDate : reminderNow.due,
    },
  };
}

/**
 * Decides one sync run. `tasks` and `reminders` hold the open and recently completed items of
 * the two synced lists; an item missing from them was deleted, moved, or finished long ago, and
 * its pair is left alone.
 */
export function planListSync(input: {
  tasks: readonly TaskItem[];
  reminders: readonly ReminderItem[];
  state: ListSyncState;
  links: readonly AgendaDuplicateLink[];
  maxCopies?: number;
  /** How many more open items each destination list can take and still be read in full. */
  taskRoom?: number;
  reminderRoom?: number;
}): SyncAction[] {
  const actions: SyncAction[] = [];
  const tasks = new Map(input.tasks.map((task) => [taskKey(task), task]));
  const reminders = new Map(
    input.reminders
      .filter((reminder) => !reminder.recurring)
      .map((reminder) => [reminderAgendaKey(reminder), reminder]),
  );
  const handled = new Set<string>(input.state.retired);
  let taskRoom = input.taskRoom ?? Infinity;
  let reminderRoom = input.reminderRoom ?? Infinity;

  for (const pair of input.state.pairs) {
    handled.add(pair.taskKey);
    handled.add(pair.reminderKey);
    const task = tasks.get(pair.taskKey);
    const reminder = reminders.get(pair.reminderKey);
    // Unlinking in DayBoard ends the pair. Only judge pairs whose items are both here, so a
    // link that is just catching up with a changed reminder ref is not mistaken for an unlink.
    if (task && reminder && !canSyncPair(input.links, pair)) {
      actions.push({ kind: "retire", pair });
      continue;
    }
    if (!task || !reminder) continue;
    const update = planPairUpdate(pair, task, reminder);
    // Reopens and copies share the slots from this read. Planned completions may fail.
    const reopenTask = update?.taskWrite.completed === false;
    const reopenReminder = update?.reminderWrite.completed === false;
    if ((reopenTask && taskRoom <= 0) || (reopenReminder && reminderRoom <= 0)) {
      actions.push({
        kind: "deferReopen",
        pair,
        reminder,
        destination: reopenTask ? "tasks" : "reminders",
      });
      // Keep both snapshots so the next run can still recognize the source edit.
      continue;
    }
    if (reopenTask) taskRoom -= 1;
    if (reopenReminder) reminderRoom -= 1;
    if (update || pair.pendingLink || pair.deferredReopen) {
      actions.push({
        kind: "update",
        pair,
        task,
        reminder,
        ...(update ?? { taskWrite: {}, reminderWrite: {} }),
      });
    }
  }

  // Items the user already linked in DayBoard become pairs as they are, finished or not.
  for (const [tKey, task] of tasks) {
    if (handled.has(tKey)) continue;
    const match = [...reminders].find(
      ([rKey]) => !handled.has(rKey) && linked(input.links, tKey, rKey),
    );
    if (!match) continue;
    handled.add(tKey);
    handled.add(match[0]);
    actions.push({ kind: "adopt", task, reminder: match[1], userLink: true });
  }

  // An item linked elsewhere already has a partner. Skip it when automatically pairing or copying.
  const linkedKeys = new Set(
    input.links
      .filter((link) => link.status === "accepted")
      .flatMap((link) => [link.leftKey, link.rightKey]),
  );
  const openTasks = [...tasks.entries()].filter(
    ([key, task]) => !handled.has(key) && !linkedKeys.has(key) && !task.completed,
  );
  const openReminders = [...reminders.entries()].filter(
    ([key, reminder]) => !handled.has(key) && !linkedKeys.has(key) && !reminder.completed,
  );

  // Then the same title and due date on both sides, only when that match is unique both ways.
  // Ambiguous items are neither paired nor copied; the user can link them in DayBoard.
  const same = ([tKey, task]: [string, TaskItem], [rKey, reminder]: [string, ReminderItem]) =>
    reminder.dueDate === task.due &&
    matchTitle(reminder.title) === matchTitle(task.title) &&
    !dismissed(input.links, tKey, rKey);
  for (const taskEntry of openTasks) {
    const candidates = openReminders.filter((reminderEntry) => same(taskEntry, reminderEntry));
    if (!candidates.length) continue;
    handled.add(taskEntry[0]);
    for (const [rKey] of candidates) handled.add(rKey);
    if (candidates.length !== 1) continue;
    const reminderEntry = candidates[0];
    if (openTasks.filter((other) => same(other, reminderEntry)).length !== 1) continue;
    actions.push({ kind: "adopt", task: taskEntry[1], reminder: reminderEntry[1] });
  }

  let copies = input.maxCopies ?? MAX_COPIES_PER_RUN;
  for (const [rKey, reminder] of openReminders) {
    if (handled.has(rKey) || copies <= 0 || taskRoom <= 0) continue;
    copies -= 1;
    taskRoom -= 1;
    actions.push({ kind: "copyToTasks", reminder });
  }
  for (const [tKey, task] of openTasks) {
    if (handled.has(tKey) || copies <= 0 || reminderRoom <= 0) continue;
    copies -= 1;
    reminderRoom -= 1;
    actions.push({ kind: "copyToReminders", task });
  }
  return actions;
}

export function normalizeListSyncState(value: unknown): ListSyncState {
  const record = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
  const side = (raw: unknown): SyncSide | null => {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    if (typeof item.completed !== "boolean" || typeof item.title !== "string") return null;
    const due = typeof item.due === "string" ? item.due : null;
    return { completed: item.completed, title: item.title, due };
  };
  const pairs: SyncPair[] = [];
  for (const raw of Array.isArray(record.pairs) ? record.pairs : []) {
    if (!raw || typeof raw !== "object") continue;
    const item = raw as Record<string, unknown>;
    const task = side(item.task);
    const reminder = side(item.reminder);
    if (typeof item.taskKey !== "string" || typeof item.reminderKey !== "string") continue;
    if (!task || !reminder) continue;
    const deferred = item.deferredReopen as Partial<NonNullable<SyncPair["deferredReopen"]>> | null;
    pairs.push({
      taskKey: item.taskKey,
      reminderKey: item.reminderKey,
      task,
      reminder,
      ...(item.pendingLink === true ? { pendingLink: true } : {}),
      ...(item.userLink === true ? { userLink: true } : {}),
      ...(typeof deferred?.reminderRef === "string" && typeof deferred.reminderListId === "string"
        ? {
            deferredReopen: {
              reminderRef: deferred.reminderRef,
              reminderListId: deferred.reminderListId,
            },
          }
        : {}),
    });
  }
  const retired = Array.isArray(record.retired)
    ? record.retired.filter((key): key is string => typeof key === "string").slice(-2_000)
    : [];
  return { pairs, retired };
}
