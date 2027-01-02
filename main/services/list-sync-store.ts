import * as path from "node:path";

import { app, logger } from "../platform/index.js";

import { createJsonStore } from "./json-store.js";
import { normalizeListSyncState, pairedReminderIds, type ListSyncState } from "./list-sync-plan.js";

interface ListSyncFile {
  version: 1;
  /** Per agenda scope, like the Agenda's own links: one Google account's pairs never mix with another's. */
  accounts: Record<string, ListSyncState>;
  /**
   * IDs of reminders that hold Google Tasks or Google Calendar data, from every account (or an
   * `unconfirmedTitle` when adding one failed without a clear result): ones sync
   * filled from a task, and ones added from an AI answer given with that data. They stay after a
   * pair ends or sync is turned off, because the reminder keeps what was copied into it.
   */
  googleReminders: string[];
  /** When a damaged file lost that list: any reminder created before then may hold Google data. */
  googleRemindersLostAt?: number;
}

/** IDs that couldn't be saved yet. They count at once and go out with the next save. */
const unsavedGoogleReminders = new Set<string>();
/** The file on disk was damaged and hasn't been repaired yet. */
let damaged = false;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withUnsaved(saved: readonly string[], added: readonly string[] = []): string[] {
  return [...new Set([...saved, ...unsavedGoogleReminders, ...added])];
}

function forgetUnsaved(file: ListSyncFile): void {
  for (const id of file.googleReminders) unsavedGoogleReminders.delete(id);
}

const store = createJsonStore<ListSyncFile>({
  path: () => path.join(app.getPath("userData"), "list-sync.json"),
  onDamaged: () => {
    damaged = true;
  },
  parse: (value) => {
    const accounts: Record<string, ListSyncState> = {};
    const file = isRecord(value) ? value : {};
    if (isRecord(file.accounts)) {
      for (const [scope, state] of Object.entries(file.accounts))
        accounts[scope] = normalizeListSyncState(state);
    }
    const googleReminders = Array.isArray(file.googleReminders)
      ? file.googleReminders.filter((id): id is string => typeof id === "string")
      : pairedReminderIds(Object.values(accounts));
    // A missing file (null without `damaged`) means nothing was ever recorded.
    if (
      value !== null &&
      (!isRecord(value) ||
        !isRecord(value.accounts) ||
        Object.values(value.accounts).some(
          (state) => !isRecord(state) || !Array.isArray(state.pairs),
        ) ||
        (value.googleReminders !== undefined &&
          (!Array.isArray(value.googleReminders) ||
            value.googleReminders.some((id) => typeof id !== "string"))))
    )
      damaged = true;
    const lostAt = damaged
      ? Date.now()
      : typeof file.googleRemindersLostAt === "number"
        ? file.googleRemindersLostAt
        : undefined;
    return {
      version: 1,
      accounts,
      googleReminders,
      ...(lostAt !== undefined ? { googleRemindersLostAt: lostAt } : {}),
    };
  },
});

export async function readListSyncState(scope: string): Promise<ListSyncState> {
  const file = await store.read();
  return structuredClone(file.accounts[scope] ?? { pairs: [], retired: [] });
}

export async function updateListSyncState(
  scope: string,
  change: (state: ListSyncState) => void,
  /** IDs of reminders that now hold a Google task's data, saved together with the change. */
  googleReminders: readonly string[] = [],
): Promise<ListSyncState> {
  const file = await store.update((current) => {
    const next = structuredClone(current);
    const state = next.accounts[scope] ?? { pairs: [], retired: [] };
    change(state);
    state.retired = state.retired.slice(-2_000);
    next.accounts[scope] = state;
    next.googleReminders = withUnsaved(next.googleReminders, googleReminders);
    return next;
  });
  forgetUnsaved(file);
  return structuredClone(file.accounts[scope]);
}

/** Which reminders hold Google data (see `ListSyncFile`). `lostAt` is null while the list is intact. */
export async function readGoogleReminders(): Promise<{
  ids: ReadonlySet<string>;
  lostAt: number | null;
}> {
  let file = await store.read();
  // Save the time of the loss, so reminders made from now on don't count after a restart.
  if (damaged) {
    damaged = false;
    await addGoogleReminders([]).catch((error) =>
      logger.warn("list-sync", "Could not repair the damaged sync file", error),
    );
    file = await store.read();
  }
  return {
    ids: new Set([...file.googleReminders, ...unsavedGoogleReminders]),
    lostAt: file.googleRemindersLostAt ?? null,
  };
}

/** Counts these reminders from now on, even if saving the list fails. */
export async function addGoogleReminders(ids: readonly string[]): Promise<void> {
  for (const id of ids) unsavedGoogleReminders.add(id);
  forgetUnsaved(
    await store.update((current) => ({
      ...current,
      googleReminders: withUnsaved(current.googleReminders),
    })),
  );
}

/** Saves what an earlier failed save left out before a normal quit, so it isn't lost. */
export async function drainListSyncStore(): Promise<void> {
  if (unsavedGoogleReminders.size) await addGoogleReminders([]);
}
