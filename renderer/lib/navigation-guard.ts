import type { RouterHistory } from "@tanstack/react-router";

type LeaveResult = boolean | (() => void);
const guards = new WeakMap<
  RouterHistory,
  { canLeave: () => Promise<LeaveResult>; attempt: number }
>();

/** Memory history skips route blockers on back/forward; editors can guard those commands too. */
export function registerNavigationGuard(
  history: RouterHistory,
  canLeave: () => Promise<LeaveResult>,
) {
  const guard = { canLeave, attempt: 0 };
  guards.set(history, guard);
  return () => {
    if (guards.get(history) === guard) guards.delete(history);
  };
}

/** Flushes the editor and lets it replace the current entry before navigation. */
export async function canNavigate(history: RouterHistory): Promise<boolean> {
  const location = history.location;
  const guard = guards.get(history);
  if (guard) {
    const attempt = ++guard.attempt;
    const result = await guard.canLeave();
    if (
      !result ||
      history.location !== location ||
      guards.get(history) !== guard ||
      guard.attempt !== attempt
    )
      return false;
    if (typeof result === "function") result();
    return true;
  }
  return history.location === location;
}

export async function navigateHistory(history: RouterHistory, direction: "back" | "forward") {
  if (await canNavigate(history)) history[direction]();
}
