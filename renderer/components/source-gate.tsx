import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { Button, Callout, EmptyState } from "@renderer/ui";
import type { SourceResult } from "@main/shared-types";

import { errorMessage, invoke, openSettings } from "../lib/ipc";
import { useAccounts, useRequestRemindersAccess } from "../lib/queries";
import { GmailConnect } from "./gmail-connect";
import { GoogleConnect, GoogleReconnectButton } from "./google-sign-in";
import { MailAccountConnect } from "./mail-account-connect";
import { RowsSkeleton } from "./section-card";

type UnavailableResult = Exclude<SourceResult<unknown>, { state: "ok" }>;

export function SourceGate<T>({
  query,
  label,
  otherActions,
  children,
}: {
  query: UseQueryResult<SourceResult<T>>;
  label: string;
  /** Another way to connect, beside signing in with Google. */
  otherActions?: ReactNode;
  children: (items: T[]) => ReactNode;
}) {
  if (query.isPending) return <RowsSkeleton rows={6} />;
  if (query.isError) {
    return (
      <Callout
        color="red"
        role="alert"
        actions={
          <Button size="small" onClick={() => void query.refetch()}>
            Retry
          </Button>
        }
      >
        {errorMessage(query.error)}
      </Callout>
    );
  }
  if (query.data.state === "ok") return <>{children(query.data.items)}</>;
  return <SourceEmptyState result={query.data} label={label} otherActions={otherActions} />;
}

function MailNotConnected({ label, otherActions }: { label: string; otherActions?: ReactNode }) {
  const otherMail = useAccounts().data?.otherMail;
  return otherMail?.email ? (
    <EmptyState
      placement="viewport"
      title="Email Needs a New Password"
      description={`The server stopped accepting the saved password for ${otherMail.email}.`}
      actions={<MailAccountConnect label="Enter a New Password" />}
    />
  ) : (
    <EmptyState
      placement="viewport"
      title="Connect Gmail"
      description={`Add a Gmail app password to show your ${label}. It takes about a minute.`}
      actions={
        <>
          <GmailConnect />
          {otherActions}
        </>
      }
    />
  );
}

function SourceEmptyState({
  result,
  label,
  otherActions,
}: {
  result: UnavailableResult;
  label: string;
  otherActions?: ReactNode;
}) {
  const requestAccess = useRequestRemindersAccess();

  switch (result.state) {
    case "disabled":
      return (
        <EmptyState
          placement="viewport"
          title="Turned Off"
          description={`${label} is hidden from your dashboard. Turn it back on in Settings → Sources.`}
          actions={<Button onClick={() => void openSettings()}>Open Settings</Button>}
        />
      );
    case "needs-setup":
      return (
        <EmptyState
          placement="viewport"
          title="Google Sign-In Unavailable"
          description="This build can't open Google sign-in yet. Open Settings → Sources for account status, or try again after an update."
          actions={
            <>
              <Button onClick={() => void openSettings()}>Open Settings</Button>
              {otherActions}
            </>
          }
        />
      );
    case "not-connected":
      return (
        <EmptyState
          placement="viewport"
          title="Google Isn't Connected"
          description={`Sign in with Google to show your ${label}.`}
          actions={
            <>
              <GoogleConnect />
              {otherActions}
            </>
          }
        />
      );
    case "not-granted":
      return (
        <EmptyState
          placement="viewport"
          title="Google Permission Needed"
          description={`DayBoard wasn’t given permission to show your ${label}. Sign in again and tick it on Google’s screen.`}
          actions={<GoogleReconnectButton />}
        />
      );
    case "mail-not-connected":
      return <MailNotConnected label={label} otherActions={otherActions} />;
    case "no-access":
      return result.access === "not-determined" ? (
        <EmptyState
          placement="viewport"
          title="Allow Reminders Access"
          description="DayBoard needs permission to show and update your Apple Reminders."
          actions={
            <Button onClick={() => requestAccess.mutate()} disabled={requestAccess.isPending}>
              Allow Access
            </Button>
          }
        />
      ) : (
        <EmptyState
          placement="viewport"
          title="Reminders Access Is Off"
          description="Turn on access for DayBoard in System Settings → Privacy & Security → Reminders."
          actions={
            <Button onClick={() => void invoke("reminders:openSettings")}>
              Open Privacy Settings
            </Button>
          }
        />
      );
  }
}

export function sourceHint(
  result: SourceResult<unknown> | undefined,
  label: string,
): string | null {
  if (!result || result.state === "ok") return null;
  if (result.state === "disabled") return `${label} is turned off in Settings.`;
  if (result.state === "no-access") return `Allow Reminders access to see ${label}.`;
  if (result.state === "needs-setup")
    return `Google sign-in isn't available for ${label} in this build.`;
  if (result.state === "not-granted") return `Sign in again and allow ${label} on Google’s screen.`;
  if (result.state === "mail-not-connected") return `Connect Gmail in Settings to see ${label}.`;
  return `Sign in with Google to see ${label}.`;
}

/** Short status for summary tiles. */
export function sourceStatusShort(
  result: SourceResult<unknown> | undefined,
  otherMail = false,
): string | null {
  if (!result || result.state === "ok") return null;
  if (result.state === "no-access") return "Needs access";
  if (result.state === "needs-setup") return "Sign-in unavailable";
  if (result.state === "disabled") return "Turned off";
  if (result.state === "not-granted") return "Needs permission";
  if (result.state === "mail-not-connected")
    return otherMail ? "Needs a new password" : "Connect Gmail";
  return "Not signed in";
}
