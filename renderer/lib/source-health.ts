import type { AccountsStatus, SourceResult } from "@main/shared-types";

export type SourceHealth = "ok" | "loading" | "not-connected" | "problem";

interface Accounts {
  google: Pick<AccountsStatus["google"], "connected">;
  gmail: Pick<AccountsStatus["gmail"], "email" | "rejected">;
  otherMail?: Pick<NonNullable<AccountsStatus["otherMail"]>, "email">;
}

/**
 * Whether a source that is turned on needs the user. Every source is on by default, so one that
 * was never connected is a choice, not a fault. A connection that stopped working is a fault, and
 * its result alone looks the same as never connected; what the account status still holds tells
 * them apart. `accounts` is undefined while that status loads and null when it couldn't be read.
 */
export function sourceHealth(
  query: { isError: boolean; data?: SourceResult<unknown> },
  accounts: Accounts | null | undefined,
): SourceHealth {
  if (query.isError) return "problem";
  const { data } = query;
  if (!data) return "loading";
  const unless = (broken: boolean | undefined): SourceHealth =>
    accounts === null || broken ? "problem" : "not-connected";
  switch (data.state) {
    case "ok":
      return data.refreshError || data.coverage?.complete === false ? "problem" : "ok";
    case "disabled":
      return "ok";
    case "not-granted":
      return "problem";
    case "needs-setup":
      return "not-connected";
    case "not-connected":
      return unless(accounts?.google.connected);
    case "mail-not-connected":
      // A saved address means a password was accepted once, even before its rejection is known.
      return unless(
        Boolean(accounts?.gmail.email || accounts?.otherMail?.email) || accounts?.gmail.rejected,
      );
    case "no-access":
      // Once macOS has asked, access may have worked until it was turned off.
      return data.access === "not-determined" ? "not-connected" : "problem";
  }
}
