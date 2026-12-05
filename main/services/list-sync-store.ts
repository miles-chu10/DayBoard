import * as path from "node:path";

import { app } from "../platform/index.js";

import { createJsonStore } from "./json-store.js";
import { normalizeListSyncState, type ListSyncState } from "./list-sync-plan.js";

interface ListSyncFile {
  version: 1;
  /** Per agenda scope, like the Agenda's own links: one Google account's pairs never mix with another's. */
  accounts: Record<string, ListSyncState>;
}

const store = createJsonStore<ListSyncFile>({
  path: () => path.join(app.getPath("userData"), "list-sync.json"),
  parse: (value) => {
    const accounts: Record<string, ListSyncState> = {};
    const raw =
      value && typeof value === "object" ? (value as Record<string, unknown>).accounts : null;
    if (raw && typeof raw === "object") {
      for (const [scope, state] of Object.entries(raw))
        accounts[scope] = normalizeListSyncState(state);
    }
    return { version: 1, accounts };
  },
});

export async function readListSyncState(scope: string): Promise<ListSyncState> {
  const file = await store.read();
  return structuredClone(file.accounts[scope] ?? { pairs: [], retired: [] });
}

export async function updateListSyncState(
  scope: string,
  change: (state: ListSyncState) => void,
): Promise<ListSyncState> {
  const file = await store.update((current) => {
    const next = structuredClone(current);
    const state = next.accounts[scope] ?? { pairs: [], retired: [] };
    change(state);
    state.retired = state.retired.slice(-2_000);
    next.accounts[scope] = state;
    return next;
  });
  return structuredClone(file.accounts[scope]);
}
