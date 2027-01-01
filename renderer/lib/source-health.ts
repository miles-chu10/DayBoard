import type { AccountsStatus, SourceResult } from "@main/shared-types";

export type SourceHealth = "ok" | "loading" | "not-connected" | "problem";

interface Accounts {
  google: Pick<AccountsStatus["google"], "connected">;
  gmail: Pick<AccountsStatus["gmail"], "rejected">;
}

/**
 * Whether a source that is turned on needs the user. Every source is on by default, so one that
 * was never connected is a choice, not a fault. A connection that stopped working is a fault:
 * the account status still says connected then, and only the source's own result shows it.
 */
export function sourceHealth(
  query: { isError: boolean; data?: SourceResult<unknown> },
  accounts: Accounts | undefined,
): SourceHealth {
  if (query.isError) return "problem";
  const { data } = query;
  if (!data) return "loading";
  switch (data.state) {
    case "ok":
      return data.refreshError || data.coverage?.complete === false ? "problem" : "ok";
    case "disabled":
      return "ok";
    case "not-granted":
      return "problem";
    case "not-connected":
      return accounts?.google.connected ? "problem" : "not-connected";
    case "mail-not-connected":
      return accounts?.gmail.rejected ? "problem" : "not-connected";
    default:
      return "not-connected";
  }
}
