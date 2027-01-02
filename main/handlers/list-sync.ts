// Reminders ↔ Google Tasks sync: reads the two chosen lists, plans with list-sync-plan.ts and
// applies the writes. Runs in the main process every few minutes while it is turned on.

import { ipcMain, logger } from "../platform/index.js";

import type { ListSyncStatus, ReminderItem, TaskItem } from "../shared-types.js";
import { reminderAgendaKey } from "../../shared/agenda-identities.js";
import {
  getAgendaState,
  removeAgendaDuplicateLink,
  setAgendaDuplicateLink,
} from "../services/agenda-store.js";
import {
  createReminderItem,
  getRemindersAccess,
  getReminderInList,
  listReminderLists,
  listRemindersInList,
  setReminderCompleted,
  updateReminder,
} from "../services/apple-reminders.js";
import { isDemoMode } from "../services/demo-data.js";
import {
  GoogleApiError,
  createTask,
  getTaskInList,
  listTasksInList,
  setTaskCompleted,
  updateTask,
} from "../services/google-api.js";
import { GoogleAuthError, getGoogleStatus } from "../services/google-auth.js";
import {
  OPEN_ITEMS_PER_LIST_CAP,
  canSyncPair,
  pairInLists,
  pairLinkMadeBySync,
  planListSync,
  rekeyPairs,
  reminderIds,
  syncedPair,
  taskKey,
  type SyncAction,
  type SyncPair,
  type SyncSide,
} from "../services/list-sync-plan.js";
import {
  addGoogleReminders,
  readListSyncState,
  updateListSyncState,
} from "../services/list-sync-store.js";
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

async function finishPairLink(scope: string, pair: SyncPair): Promise<void> {
  await setAgendaDuplicateLink(scope, linkInput(pair.taskKey, pair.reminderKey));
  await updateListSyncState(scope, (state) => {
    const saved = state.pairs.find(
      (entry) => entry.taskKey === pair.taskKey && entry.reminderKey === pair.reminderKey,
    );
    if (saved) delete saved.pendingLink;
  });
}

async function recordCopy(
  scope: string,
  task: TaskItem,
  reminder: ReminderItem,
  googleReminders: string[] = [],
): Promise<void> {
  const keys = { taskKey: taskKey(task), reminderKey: reminderAgendaKey(reminder) };
  const pair = syncedPair(keys, task, reminder);
  // Keep the provider IDs if linking fails. Title/date matching cannot recover a renamed copy.
  await updateListSyncState(
    scope,
    (state) => state.pairs.push({ ...pair, pendingLink: true }),
    googleReminders,
  );
  await finishPairLink(scope, pair);
}

async function replacePair(scope: string, previous: SyncPair, next: SyncPair): Promise<void> {
  await updateListSyncState(scope, (state) => {
    const index = state.pairs.findIndex(
      (pair) => pair.taskKey === previous.taskKey && pair.reminderKey === previous.reminderKey,
    );
    if (index >= 0) state.pairs[index] = next;
  });
}

/** Applies one planned action. Returns whether it changed Google Tasks, Reminders or the Agenda. */
async function apply(
  action: Exclude<SyncAction, { kind: "deferReopen" }>,
  scope: string,
  config: { taskListId: string; reminderListId: string },
  checkContext: () => Promise<void>,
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
      // A match can be a copy whose record was lost, so it counts as holding Google data too.
      await updateListSyncState(
        scope,
        (state) => {
          const next = syncedPair(pair, action.task, action.reminder);
          state.pairs.push(action.userLink ? { ...next, userLink: true } : next);
        },
        reminderIds(action.reminder),
      );
      // The reminder itself didn't change, but windows need its new mark.
      return { tasks: false, reminders: true, agenda: true };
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
      await recordCopy(scope, task, reminder);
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
      await recordCopy(scope, task, reminder, reminderIds(reminder));
      return { tasks: false, reminders: true, agenda: true };
    }
    case "update": {
      const { task, taskWrite, reminderWrite } = action;
      if (action.pair.pendingLink) await finishPairLink(scope, action.pair);
      let reminder: ReminderItem = action.reminder;
      const applied: Partial<SyncSide> = {};
      // Recorded before the write, so the reminder never holds Google data unrecorded.
      if (Object.keys(reminderWrite).length) await addGoogleReminders(reminderIds(reminder));
      try {
        if (taskWrite.title !== undefined || taskWrite.due !== undefined) {
          await checkContext();
          await updateTask({
            listId: task.listId,
            taskId: task.id,
            title: taskWrite.title ?? task.title,
            due: taskWrite.due !== undefined ? taskWrite.due : task.due,
          });
          if (taskWrite.title !== undefined) applied.title = taskWrite.title;
          if (taskWrite.due !== undefined) applied.due = taskWrite.due;
        }
        if (taskWrite.completed !== undefined) {
          await checkContext();
          await setTaskCompleted(task.listId, task.id, taskWrite.completed);
          applied.completed = taskWrite.completed;
        }
        if (reminderWrite.title !== undefined || reminderWrite.dueDate !== undefined) {
          const previousRef = reminder.ref;
          const dueChanged = reminderWrite.dueDate !== undefined;
          const dueDate = dueChanged ? reminderWrite.dueDate : reminder.dueDate;
          await checkContext();
          reminder = await updateReminder({
            ref: reminder.ref,
            title: reminderWrite.title ?? reminder.title,
            dueChanged,
            dueDate,
            // A new date keeps the reminder's time of day and zone; Google Tasks has none to give.
            keepDueTime: true,
            priority: reminder.priority,
          });
          if (reminderWrite.title !== undefined) applied.title = reminderWrite.title;
          if (reminderWrite.dueDate !== undefined) applied.due = reminderWrite.dueDate;
          await reconcileReminderAgendaState([reminder], [previousRef], scope);
        }
        if (reminderWrite.completed !== undefined) {
          const previousRef = reminder.ref;
          await checkContext();
          reminder = await setReminderCompleted(reminder.ref, reminderWrite.completed);
          applied.completed = reminderWrite.completed;
          await reconcileReminderAgendaState([reminder], [previousRef], scope);
        }
      } catch (error) {
        if (Object.keys(applied).length) {
          // Remember acknowledged fields so a retry cannot treat its own earlier write as a user edit.
          // finishPairLink already cleared pendingLink in storage; restoring it would let a later
          // run re-create a link the user removed.
          await replacePair(scope, action.pair, {
            taskKey: action.pair.taskKey,
            reminderKey: reminderAgendaKey(reminder),
            task: { ...action.pair.task, ...applied },
            reminder: { ...action.pair.reminder, ...applied },
            ...(action.pair.userLink ? { userLink: true } : {}),
            ...(action.pair.deferredReopen
              ? { deferredReopen: { ...action.pair.deferredReopen, reminderRef: reminder.ref } }
              : {}),
          });
        }
        throw error;
      }
      await replacePair(scope, action.pair, {
        ...syncedPair(
          { taskKey: action.pair.taskKey, reminderKey: reminderAgendaKey(reminder) },
          task,
          action.reminder,
          taskWrite,
          reminderWrite,
        ),
        ...(action.pair.userLink ? { userLink: true } : {}),
      });
      const wroteTask = Object.keys(taskWrite).length > 0;
      const wroteReminder = Object.keys(reminderWrite).length > 0;
      return {
        tasks: wroteTask,
        reminders: wroteReminder,
        agenda: action.pair.pendingLink === true,
      };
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
  const epoch = accountEpoch;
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

  const scope = await requireAgendaScope();
  if (scope === "local" || epoch !== accountEpoch)
    return setStatus({ state: "waiting", message: "Sign in with Google to sync.", pairs: 0 });
  const since = new Date(Date.now() - COMPLETED_WINDOW_MS);
  const reminderListId = config.reminderListId;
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
  const reminderResult = await listRemindersInList(config.reminderListId, since);
  const reminders = [...reminderResult.items];
  // Move Agenda links and sync pairs off transport refs first, as the Reminders list view does.
  await reconcileReminderAgendaState(reminders, [], scope);
  if (rekeyPairs(await readListSyncState(scope), reminders))
    await updateListSyncState(scope, (state) => void rekeyPairs(state, reminders));

  const changed = { tasks: false, reminders: false, agenda: false };
  const failures: string[] = [];
  const deferredReopens = { tasks: 0, reminders: 0 };
  let settingsChanged = false;
  const staleContext = new Error("List sync context changed");
  async function checkContext(): Promise<void> {
    const currentScope = await requireAgendaScope();
    const latest = (await getSettings()).listSync;
    settingsChanged =
      !latest.enabled ||
      latest.taskListId !== config.taskListId ||
      latest.reminderListId !== config.reminderListId;
    if (settingsChanged || epoch !== accountEpoch || currentScope !== scope) throw staleContext;
  }

  // Pairs left from a list chosen earlier no longer sync. Drop them and the Agenda links sync made
  // for them, so their items in the chosen lists are copied again instead of counted as synced.
  const lists = { taskListId: config.taskListId, reminderListId };
  const stale = (await readListSyncState(scope)).pairs.filter((pair) => !pairInLists(pair, lists));
  if (stale.length) {
    try {
      await trackPendingWrite(async () => {
        await checkContext();
        for (const pair of stale) {
          if (pairLinkMadeBySync(pair))
            await removeAgendaDuplicateLink(scope, pair.taskKey, pair.reminderKey);
        }
        await updateListSyncState(scope, (state) => {
          state.pairs = state.pairs.filter((pair) => pairInLists(pair, lists));
        });
      });
      changed.agenda = true;
    } catch (error) {
      if (error !== staleContext) throw error;
    }
  }

  const [state, agenda] = await Promise.all([readListSyncState(scope), getAgendaState(scope)]);
  const capped = !taskResult.complete || !reminderResult.complete;

  // Recover only previously deferred pairs so ordinary sync keeps its bounded history reads.
  const tasks = [...taskResult.items];
  const taskPrefix = `task:${config.taskListId}:`;
  for (const pair of state.pairs) {
    const pending = pair.deferredReopen;
    if (
      !pending ||
      pending.reminderListId !== config.reminderListId ||
      !pair.taskKey.startsWith(taskPrefix)
    )
      continue;
    if (!canSyncPair(agenda.duplicateLinks, pair)) continue;
    try {
      if (!tasks.some((item) => taskKey(item) === pair.taskKey)) {
        await checkContext();
        const task = await getTaskInList(config.taskListId, pair.taskKey.slice(taskPrefix.length));
        tasks.push(task);
      }
      if (!reminders.some((item) => reminderAgendaKey(item) === pair.reminderKey)) {
        await checkContext();
        const reminder = await getReminderInList(
          pending.reminderRef,
          config.reminderListId,
          pair.reminderKey.slice("reminder:".length),
        );
        reminders.push(reminder);
      }
    } catch (error) {
      if (error === staleContext) break;
      logger.warn("list-sync", "Could not resolve a deferred reopen", error);
      failures.push("A deferred reopen could not find its original pair in the selected lists.");
    }
  }

  const actions = planListSync({
    tasks,
    reminders,
    state,
    links: agenda.duplicateLinks,
    maxCopies: capped ? 0 : undefined,
    taskRoom:
      OPEN_ITEMS_PER_LIST_CAP -
      taskResult.openCount -
      tasks.slice(taskResult.items.length).filter((item) => !item.completed).length,
    reminderRoom: OPEN_ITEMS_PER_LIST_CAP - reminders.filter((item) => !item.completed).length,
  });

  for (const action of actions) {
    try {
      if (action.kind === "deferReopen") {
        await checkContext();
        const pending = action.pair.deferredReopen;
        if (
          pending?.reminderRef !== action.reminder.ref ||
          pending?.reminderListId !== reminderListId
        ) {
          await trackPendingWrite(() =>
            replacePair(scope, action.pair, {
              ...action.pair,
              deferredReopen: {
                reminderRef: action.reminder.ref,
                reminderListId,
              },
            }),
          );
        }
        deferredReopens[action.destination] += 1;
        continue;
      }
      const result = await trackPendingWrite(async () => {
        await checkContext();
        if (
          action.kind === "update" &&
          action.pair.deferredReopen &&
          !canSyncPair((await getAgendaState(scope)).duplicateLinks, action.pair)
        ) {
          return { tasks: false, reminders: false, agenda: false };
        }
        return apply(action, scope, config, checkContext);
      });
      changed.tasks ||= result.tasks;
      changed.reminders ||= result.reminders;
      changed.agenda ||= result.agenda;
    } catch (error) {
      if (error === staleContext) break;
      logger.warn("list-sync", `Could not sync (${action.kind})`, error);
      failures.push(describeError(error));
    }
  }
  if (changed.tasks) ipcMain.broadcast("data:changed", { source: "tasks" });
  if (changed.reminders) ipcMain.broadcast("data:changed", { source: "reminders" });
  if (changed.agenda) {
    ipcMain.broadcast("agenda:changed", { scope, state: await getAgendaState(scope) });
  }
  if (settingsChanged) {
    const latest = (await getSettings()).listSync;
    return latest.enabled
      ? setStatus({
          state: "waiting",
          message: "Sync settings changed. Sync will resume shortly.",
          pairs: 0,
        })
      : setStatus({ state: "off", message: "", pairs: 0 });
  }
  if (epoch !== accountEpoch || (await requireAgendaScope()) !== scope)
    return setStatus({
      state: "waiting",
      message: "The connected account changed. Sync will resume shortly.",
      pairs: 0,
    });
  const pairs = (await readListSyncState(scope)).pairs.filter((pair) =>
    pairInLists(pair, lists),
  ).length;
  const messages: string[] = [];
  if (failures.length) {
    messages.push(
      `${failures.length} ${failures.length === 1 ? "item" : "items"} didn't sync: ${failures[0]}`,
    );
  } else if (capped) {
    messages.push(
      "New items weren't copied because a selected list is too long to check for duplicates.",
    );
  }
  for (const [count, name] of [
    [deferredReopens.tasks, "Google Tasks"],
    [deferredReopens.reminders, "Reminders"],
  ] as const) {
    if (count > 0) {
      messages.push(
        `${count} ${count === 1 ? "item is" : "items are"} waiting to reopen. Free space in the selected ${name} list.`,
      );
    }
  }
  return setStatus({
    state: failures.length ? "error" : "ok",
    message: messages.join(" "),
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
