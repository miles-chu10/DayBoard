// Reminders ↔ Google Tasks sync: reads the two chosen lists, plans with list-sync-plan.ts and
// applies the writes. Runs in the main process every few minutes while it is turned on.

import { ipcMain, logger } from "../platform/index.js";

import type { ListSyncStatus, ReminderItem, TaskItem } from "../shared-types.js";
import { reminderAgendaKey } from "../../shared/agenda-identities.js";
import { getAgendaState, setAgendaDuplicateLink } from "../services/agenda-store.js";
import {
  createReminderItem,
  getRemindersAccess,
  listCompletedReminders,
  listReminderLists,
  listReminders,
  setReminderCompleted,
  updateReminder,
} from "../services/apple-reminders.js";
import { isDemoMode } from "../services/demo-data.js";
import {
  GoogleApiError,
  createTask,
  listTasksInList,
  setTaskCompleted,
  updateTask,
} from "../services/google-api.js";
import { GoogleAuthError, getGoogleStatus } from "../services/google-auth.js";
import {
  planListSync,
  rekeyPairs,
  syncedPair,
  taskKey,
  type SyncAction,
} from "../services/list-sync-plan.js";
import { readListSyncState, updateListSyncState } from "../services/list-sync-store.js";
import { trackPendingWrite } from "../services/pending-writes.js";
import { getSettings, onSettingsChanged } from "../services/settings-store.js";
import {
  onAccountsChanged,
  reconcileReminderAgendaState,
  requireAgendaScope,
} from "./productivity.js";

const MIN_INTERVAL = 5 * 60_000;
/** How far back a finished item still counts, so a completion made while DayBoard was closed syncs. */
const COMPLETED_WINDOW_MS = 14 * 24 * 60 * 60_000;

let status: ListSyncStatus = { state: "off", message: "", lastRunAt: null, pairs: 0 };
let running: Promise<ListSyncStatus> | null = null;
let accountEpoch = 0;

function setStatus(next: Omit<ListSyncStatus, "lastRunAt"> & { lastRunAt?: string | null }) {
  status = { ...next, lastRunAt: next.lastRunAt === undefined ? status.lastRunAt : next.lastRunAt };
  ipcMain.broadcast("listSync:changed", status);
  return status;
}

function linkInput(a: string, b: string) {
  return { leftKey: a, rightKey: b, status: "accepted" as const };
}

/** Applies one planned action. Returns whether it changed Google Tasks, Reminders or the Agenda. */
async function apply(
  action: SyncAction,
  scope: string,
  config: { taskListId: string; reminderListId: string },
): Promise<{ tasks: boolean; reminders: boolean; agenda: boolean }> {
  switch (action.kind) {
    case "retire": {
      await updateListSyncState(scope, (state) => {
        state.pairs = state.pairs.filter(
          (pair) =>
            pair.taskKey !== action.pair.taskKey || pair.reminderKey !== action.pair.reminderKey,
        );
        state.retired.push(action.pair.taskKey, action.pair.reminderKey);
      });
      return { tasks: false, reminders: false, agenda: false };
    }
    case "adopt": {
      const pair = {
        taskKey: taskKey(action.task),
        reminderKey: reminderAgendaKey(action.reminder),
      };
      await setAgendaDuplicateLink(scope, linkInput(pair.taskKey, pair.reminderKey));
      await updateListSyncState(scope, (state) => {
        state.pairs.push(syncedPair(pair, action.task, action.reminder));
      });
      return { tasks: false, reminders: false, agenda: true };
    }
    case "copyToTasks": {
      const { reminder } = action;
      const created = await createTask({
        title: reminder.title,
        notes: reminder.notes ?? undefined,
        due: reminder.dueDate ?? undefined,
        listId: config.taskListId,
      });
      const task: TaskItem = {
        id: created.taskId,
        listId: created.listId,
        listTitle: "",
        title: reminder.title,
        notes: reminder.notes,
        due: reminder.dueDate,
        completed: false,
        completedAt: null,
      };
      const pair = { taskKey: taskKey(task), reminderKey: reminderAgendaKey(reminder) };
      // Link before recording the pair: if DayBoard stops in between, the next run adopts the link.
      await setAgendaDuplicateLink(scope, linkInput(pair.taskKey, pair.reminderKey));
      await updateListSyncState(scope, (state) => {
        state.pairs.push(syncedPair(pair, task, reminder));
      });
      return { tasks: true, reminders: false, agenda: true };
    }
    case "copyToReminders": {
      const { task } = action;
      const reminder = await createReminderItem({
        title: task.title,
        notes: task.notes ?? undefined,
        dueDate: task.due ?? undefined,
        listId: config.reminderListId,
      });
      const pair = { taskKey: taskKey(task), reminderKey: reminderAgendaKey(reminder) };
      await setAgendaDuplicateLink(scope, linkInput(pair.taskKey, pair.reminderKey));
      await updateListSyncState(scope, (state) => {
        state.pairs.push(syncedPair(pair, task, reminder));
      });
      return { tasks: false, reminders: true, agenda: true };
    }
    case "update": {
      const { task, taskWrite, reminderWrite } = action;
      let reminder: ReminderItem = action.reminder;
      if (taskWrite.title !== undefined || taskWrite.due !== undefined) {
        await updateTask({
          listId: task.listId,
          taskId: task.id,
          title: taskWrite.title ?? task.title,
          notes: task.notes ?? "",
          due: taskWrite.due !== undefined ? taskWrite.due : task.due,
        });
      }
      if (taskWrite.completed !== undefined)
        await setTaskCompleted(task.listId, task.id, taskWrite.completed);
      if (reminderWrite.title !== undefined || reminderWrite.dueDate !== undefined) {
        const previousRef = reminder.ref;
        const dueChanged = reminderWrite.dueDate !== undefined;
        const dueDate = dueChanged ? reminderWrite.dueDate : reminder.dueDate;
        reminder = await updateReminder({
          ref: reminder.ref,
          title: reminderWrite.title ?? reminder.title,
          notes: reminder.notes ?? "",
          dueChanged,
          dueDate,
          // A new date keeps the reminder's time of day; Google Tasks has none to give.
          dueTime: dueDate ? reminder.dueTime : null,
          priority: reminder.priority,
        });
        await reconcileReminderAgendaState([reminder], [previousRef], scope);
      }
      if (reminderWrite.completed !== undefined) {
        const previousRef = reminder.ref;
        reminder = await setReminderCompleted(reminder.ref, reminderWrite.completed);
        await reconcileReminderAgendaState([reminder], [previousRef], scope);
      }
      const reminderKey = reminderAgendaKey(reminder);
      await updateListSyncState(scope, (state) => {
        const index = state.pairs.findIndex(
          (pair) =>
            pair.taskKey === action.pair.taskKey && pair.reminderKey === action.pair.reminderKey,
        );
        if (index < 0) return;
        state.pairs[index] = syncedPair(
          { taskKey: action.pair.taskKey, reminderKey },
          task,
          action.reminder,
          taskWrite,
          reminderWrite,
        );
      });
      const wroteTask = Object.keys(taskWrite).length > 0;
      const wroteReminder = Object.keys(reminderWrite).length > 0;
      return { tasks: wroteTask, reminders: wroteReminder, agenda: false };
    }
  }
}

function describeError(error: unknown): string {
  if (error instanceof GoogleAuthError) return "Sign in with Google again to keep syncing.";
  if (error instanceof GoogleApiError && error.rateLimited)
    return "Google is busy right now. Sync will try again in a few minutes.";
  return error instanceof Error ? error.message : String(error);
}

async function syncOnce(): Promise<ListSyncStatus> {
  if (isDemoMode()) return setStatus({ state: "off", message: "", pairs: 0 });
  const config = (await getSettings()).listSync;
  if (!config.enabled) return setStatus({ state: "off", message: "", pairs: 0 });
  if (!config.taskListId || !config.reminderListId)
    return setStatus({
      state: "needs-setup",
      message: "Choose a Google Tasks list and a Reminders list to sync.",
      pairs: 0,
    });
  if (!(await getGoogleStatus()).connected)
    return setStatus({ state: "waiting", message: "Sign in with Google to sync.", pairs: 0 });
  if ((await getRemindersAccess()) !== "full-access")
    return setStatus({
      state: "waiting",
      message: "Allow DayBoard to use Reminders to sync.",
      pairs: 0,
    });

  const epoch = accountEpoch;
  const scope = await requireAgendaScope();
  const since = new Date(Date.now() - COMPLETED_WINDOW_MS);
  const reminderLists = await listReminderLists();
  if (!reminderLists.some((list) => list.id === config.reminderListId))
    return setStatus({
      state: "error",
      message: "The Reminders list chosen for sync is gone. Choose another.",
      pairs: 0,
    });
  let taskResult: Awaited<ReturnType<typeof listTasksInList>>;
  try {
    taskResult = await listTasksInList(config.taskListId, since);
  } catch (error) {
    if (error instanceof GoogleApiError && error.status === 404)
      return setStatus({
        state: "error",
        message: "The Google Tasks list chosen for sync is gone. Choose another.",
        pairs: 0,
      });
    throw error;
  }
  const [openReminders, doneReminders] = await Promise.all([
    listReminders(),
    listCompletedReminders(since),
  ]);
  const allReminders = [...openReminders, ...doneReminders];
  // Move Agenda links and sync pairs off transport refs first, as the Reminders list view does.
  await reconcileReminderAgendaState(allReminders, [], scope);
  const reminders = allReminders.filter((item) => item.listId === config.reminderListId);
  if (rekeyPairs(await readListSyncState(scope), reminders))
    await updateListSyncState(scope, (state) => void rekeyPairs(state, reminders));

  const [state, agenda] = await Promise.all([readListSyncState(scope), getAgendaState(scope)]);
  const actions = planListSync({
    tasks: taskResult.items,
    reminders,
    state,
    links: agenda.duplicateLinks,
  });

  const changed = { tasks: false, reminders: false, agenda: false };
  const failures: string[] = [];
  for (const action of actions) {
    // A different Google account now owns the Agenda; nothing planned for the old one applies.
    if (epoch !== accountEpoch) break;
    try {
      const result = await trackPendingWrite(() => apply(action, scope, config));
      changed.tasks ||= result.tasks;
      changed.reminders ||= result.reminders;
      changed.agenda ||= result.agenda;
    } catch (error) {
      logger.warn("list-sync", `Could not sync (${action.kind})`, error);
      failures.push(describeError(error));
    }
  }
  if (changed.tasks) ipcMain.broadcast("data:changed", { source: "tasks" });
  if (changed.reminders) ipcMain.broadcast("data:changed", { source: "reminders" });
  if (changed.agenda) {
    ipcMain.broadcast("agenda:changed", { scope, state: await getAgendaState(scope) });
  }
  const pairs = (await readListSyncState(scope)).pairs.length;
  const capped = !taskResult.complete || openReminders.length >= 200;
  return setStatus({
    state: failures.length ? "error" : "ok",
    message: failures.length
      ? `${failures.length} ${failures.length === 1 ? "item" : "items"} didn't sync: ${failures[0]}`
      : capped
        ? "Some items weren't checked because the lists are very long."
        : "",
    pairs,
    lastRunAt: new Date().toISOString(),
  });
}

/** Runs one sync, or joins the one already running. */
export function runListSync(): Promise<ListSyncStatus> {
  running ??= syncOnce()
    .catch((error) => {
      logger.warn("list-sync", "Sync failed", error);
      return setStatus({ state: "error", message: describeError(error), pairs: status.pairs });
    })
    .finally(() => {
      running = null;
    });
  return running;
}

export function registerListSyncHandlers(): void {
  ipcMain.handle("listSync:status", () => status);
  ipcMain.handle("listSync:runNow", () => runListSync());
}

/** Starts the background loop. It does nothing while sync is off in Settings. */
export function startListSync(): void {
  if (isDemoMode()) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  async function loop(current: number) {
    await runListSync();
    if (current !== generation) return;
    const minutes = (await getSettings().catch(() => null))?.general.refreshMinutes || 5;
    if (current !== generation) return;
    timer = setTimeout(() => void loop(current), Math.max(MIN_INTERVAL, minutes * 60_000));
    timer.unref?.();
  }
  function restart(delayMs: number) {
    if (timer) clearTimeout(timer);
    const current = ++generation;
    timer = setTimeout(() => void loop(current), delayMs);
    timer.unref?.();
  }
  onAccountsChanged(() => {
    accountEpoch += 1;
    restart(10_000);
  });
  onSettingsChanged((next, previous) => {
    if (JSON.stringify(next.listSync) === JSON.stringify(previous.listSync)) return;
    restart(1_000);
  });
  // Let the windows load their own data first.
  restart(20_000);
}
