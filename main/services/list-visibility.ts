import type { SourceResult } from "../shared-types.js";

/** Items outside the lists the user turned off in Settings → Sources. */
export function inShownLists<T extends { listId?: string }>(
  items: T[],
  visibility: Record<string, boolean>,
): T[] {
  return items.filter((item) => !item.listId || visibility[item.listId] !== false);
}

/** Drops items in lists the user hid in Settings. Writes and agenda reconciliation still see them. */
export function visibleLists<T extends { listId?: string }>(
  result: SourceResult<T>,
  visibility: Record<string, boolean>,
): SourceResult<T> {
  if (result.state !== "ok") return result;
  const items = inShownLists(result.items, visibility);
  if (items.length === result.items.length) return result;
  return {
    ...result,
    items,
    ...(result.coverage ? { coverage: { ...result.coverage, loaded: items.length } } : {}),
  };
}
