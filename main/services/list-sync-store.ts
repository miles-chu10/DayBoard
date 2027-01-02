import * as path from "node:path";

import { app } from "../platform/index.js";

import { createJsonStore } from "./json-store.js";
import { normalizeListSyncState, pairedReminderIds, type ListSyncState } from "./list-sync-plan.js";

interface ListSyncFile {
  version: 1;
  /** Per agenda scope, like the Agenda's own links: one Google account's pairs never mix with another's. */
  accounts: Record<string, ListSyncState>;
  /**
   * IDs of reminders that hold a Google task's data, from every account. They stay after a pair
   * ends or sync is turned off, because the reminder keeps what was copied into it.
   */
  googleReminders: string[];
}

const store = createJsonStore<ListSyncFile>({
  path: () => path.join(app.getPath("userData"), "list-sync.json"),
  parse: (value) => {
    const accounts: Record<string, ListSyncState> = {};
    const file = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
    const raw = file.accounts;
    if (raw && typeof raw === "object") {
      for (const [scope, state] of Object.entries(raw))
        accounts[scope] = normalizeListSyncState(state);
    }
    const googleReminders = Array.isArray(file.googleReminders)
      ? file.googleReminders.filter((id): id is string => typeof id === "string")
      : pairedReminderIds(Object.values(accounts));
    return { version: 1, accounts, googleReminders };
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
    next.googleReminders = [...new Set([...next.googleReminders, ...googleReminders])];
    return next;
  });
  return structuredClone(file.accounts[scope]);
}

/** IDs of reminders that hold a Google task's data (see `ListSyncFile.googleReminders`). */
export async function readGoogleReminders(): Promise<ReadonlySet<string>> {
  return new Set((await store.read()).googleReminders);
}

export async function addGoogleReminders(ids: readonly string[]): Promise<void> {
  await store.update((current) => ({
    ...current,
    googleReminders: [...new Set([...current.googleReminders, ...ids])],
  }));
}
