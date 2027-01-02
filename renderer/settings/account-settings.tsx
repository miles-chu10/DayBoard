import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Field, FieldSet, Status, toast } from "@renderer/ui";
import type {
  AccountsStatus,
  GmailAccountStatus,
  GoogleAccountStatus,
  RemindersAccess,
} from "@main/shared-types";

import { errorMessage, invoke } from "../lib/ipc";
import { queryKeys, useRequestRemindersAccess } from "../lib/queries";
import { GmailConnect } from "../components/gmail-connect";
import { MailAccountConnect } from "../components/mail-account-connect";
import {
  GoogleConnect,
  GoogleReconnectButton,
  missingAccessText,
} from "../components/google-sign-in";

export function GoogleSettings({ status }: { status: GoogleAccountStatus | undefined }) {
  const queryClient = useQueryClient();

  const onAccountsChanged = (next: AccountsStatus) =>
    queryClient.setQueryData(queryKeys.accounts, next);

  const disconnect = useMutation({
    mutationFn: () => invoke<AccountsStatus>("google:disconnect"),
    onSuccess: (next) => {
      onAccountsChanged(next);
      toast.success("Google account disconnected");
    },
    onError: (error) => toast.error(`Couldn't disconnect: ${errorMessage(error)}`),
  });

  if (!status) {
    return (
      <FieldSet title="Google Account">
        <Field label="Status">
          <Status variant="loading">Checking…</Status>
        </Field>
      </FieldSet>
    );
  }

  if (status.connected) {
    return (
      <FieldSet
        title="Google Account"
        description="Signs in with Google in your browser for Tasks and Calendar."
      >
        <Field label="Account" description={status.email ?? "Signed in"}>
          <Status variant="success">Connected</Status>
        </Field>
        {status.missingAccess.length > 0 ? (
          <Field
            label="Permissions"
            description={`${missingAccessText(status.missingAccess)} Sign in again and tick ${status.missingAccess.length === 1 ? "it" : "them"} on Google’s screen to turn ${status.missingAccess.length === 1 ? "it" : "them"} on.`}
          >
            <Status variant="warning">Some are off</Status>
          </Field>
        ) : null}
        <Field>
          <GoogleReconnectButton />
          <Button onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>
            Sign out
          </Button>
        </Field>
      </FieldSet>
    );
  }

  return (
    <FieldSet
      title="Google Account"
      description="Connect your Google account in the browser to use Tasks and Calendar, then Gmail."
    >
      <Field
        label="Account"
        description={
          status.hasCredentials
            ? "You'll finish signing in with Google in your browser."
            : "Google sign-in isn't available in this build yet."
        }
      >
        <Status variant="neutral">Not signed in</Status>
      </Field>
      <Field>
        <GoogleConnect disabled={!status.hasCredentials} />
      </Field>
    </FieldSet>
  );
}

export function GmailSettings({
  status,
  waiting,
}: {
  status: GmailAccountStatus;
  /** Another email account is showing instead. */
  waiting: boolean;
}) {
  const queryClient = useQueryClient();
  const disconnect = useMutation({
    mutationFn: () => invoke<AccountsStatus>("gmail:disconnect"),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.accounts, next);
      toast.success("Gmail disconnected");
    },
    onError: (error) => toast.error(`Couldn't disconnect Gmail: ${errorMessage(error)}`),
  });

  return (
    <FieldSet
      title="Gmail"
      description="Connects with an app password from your Google account, the way Apple Mail does."
    >
      <Field
        label="Account"
        description={
          status.rejected
            ? "Gmail stopped accepting the app password, which happens after a Google password change. Enter a new one."
            : status.connected
              ? (status.email ?? "Connected")
              : "Add an app password to show your inbox."
        }
      >
        {status.rejected ? (
          <Status variant="warning">Needs a new password</Status>
        ) : status.connected && waiting ? (
          <Status variant="neutral">Not shown while other email is connected</Status>
        ) : status.connected ? (
          <Status variant="success">Connected</Status>
        ) : (
          <Status variant="neutral">Not connected</Status>
        )}
      </Field>
      <Field>
        <GmailConnect
          label={status.connected || status.rejected ? "Change App Password" : "Connect Gmail"}
        />
        {status.connected || status.rejected ? (
          <Button onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>
            Disconnect
          </Button>
        ) : null}
      </Field>
    </FieldSet>
  );
}

/** An email account other than Gmail, which takes Gmail's place while it is saved. */
export function OtherMailSettings({ accounts }: { accounts: AccountsStatus }) {
  const queryClient = useQueryClient();
  const status = accounts.otherMail;
  const gmailSaved = accounts.gmail.connected || accounts.gmail.rejected;
  const disconnect = useMutation({
    mutationFn: () => invoke<AccountsStatus>("mailAccount:disconnect"),
    onSuccess: (next) => {
      queryClient.setQueryData(queryKeys.accounts, next);
      toast.success(
        next.gmail.connected ? "Email disconnected. Gmail is back." : "Email disconnected",
      );
    },
    onError: (error) => toast.error(`Couldn't disconnect this email: ${errorMessage(error)}`),
  });

  return (
    <FieldSet
      title="Other Email"
      id="settings-search-other-email"
      tabIndex={-1}
      description="For IONOS, GoDaddy, iCloud, Yahoo, Fastmail and other IMAP accounts. DayBoard shows one inbox at a time, so this account replaces Gmail while it’s connected."
    >
      <Field
        label="Account"
        description={
          status?.rejected
            ? `The server stopped accepting the saved password for ${status.email}. Enter a new one.`
            : status?.email
              ? `${status.email}${gmailSaved ? ". Your Gmail connection is kept. Emails you snoozed there wait until you disconnect this account." : ""}`
              : status?.unreadable
                ? "DayBoard couldn’t read the saved account. Quit and reopen DayBoard. If that doesn’t help, connect the account again, or disconnect it to use Gmail."
                : "Connect an email account that isn’t Gmail."
        }
      >
        {status?.rejected ? (
          <Status variant="warning">Needs a new password</Status>
        ) : status?.connected ? (
          <Status variant="success">Connected</Status>
        ) : status?.unreadable ? (
          <Status variant="warning">Can’t be read</Status>
        ) : (
          <Status variant="neutral">Not connected</Status>
        )}
      </Field>
      <Field>
        <MailAccountConnect
          label={status?.email ? "Change Account or Password" : "Connect Email"}
        />
        {status?.email || status?.unreadable ? (
          <Button onClick={() => disconnect.mutate()} disabled={disconnect.isPending}>
            Disconnect
          </Button>
        ) : null}
      </Field>
    </FieldSet>
  );
}

export function RemindersSettings({ access }: { access: RemindersAccess | undefined }) {
  const request = useRequestRemindersAccess();

  const status =
    access === undefined
      ? {
          variant: "loading" as const,
          label: "Checking…",
          description: "Show and complete your Apple Reminders.",
        }
      : access === "full-access"
        ? {
            variant: "success" as const,
            label: "Allowed",
            description: "Your reminders appear on the dashboard.",
          }
        : access === "not-determined"
          ? {
              variant: "neutral" as const,
              label: "Not allowed",
              description: "Show and complete your Apple Reminders.",
            }
          : {
              variant: "warning" as const,
              label: "Off",
              description: "Turn on access in System Settings → Privacy & Security → Reminders.",
            };

  return (
    <FieldSet title="Apple Reminders">
      <Field label="Access" description={status.description}>
        <Status variant={status.variant}>{status.label}</Status>
      </Field>
      {access === "not-determined" ? (
        <Field>
          <Button onClick={() => request.mutate()} disabled={request.isPending}>
            Allow Access
          </Button>
        </Field>
      ) : access && access !== "full-access" ? (
        <Field>
          <Button onClick={() => void invoke("reminders:openSettings")}>
            Open Privacy Settings
          </Button>
        </Field>
      ) : null}
    </FieldSet>
  );
}
