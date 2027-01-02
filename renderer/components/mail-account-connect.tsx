import * as React from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Callout,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
  toast,
  type ButtonProps,
} from "@renderer/ui";
import type { AccountsStatus } from "@main/shared-types";
import {
  MAIL_PROVIDERS,
  mailProvider,
  providerForEmail,
  unsupportedMail,
  type MailProviderId,
  type MailServer,
} from "@shared/mail-providers";

import { errorMessage, invoke, openExternal } from "../lib/ipc";
import { queryKeys, useAccounts } from "../lib/queries";

interface ServerFields {
  host: string;
  port: string;
}

interface ConnectRequest {
  provider: MailProviderId;
  email: string;
  password: string;
  username: string;
  imap: MailServer;
  smtp: MailServer;
}

const serverFields = (server: MailServer | null | undefined, port: number): ServerFields => ({
  host: server?.host ?? "",
  port: String(server?.port ?? port),
});

const toServer = ({ host, port }: ServerFields): MailServer => ({ host, port: Number(port) });

function useConnectMailAccount() {
  const queryClient = useQueryClient();
  const cancelled = React.useRef(new WeakSet<ConnectRequest>());
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const mutation = useMutation({
    // The request holds the password, so it isn't kept long once the answer is in. Zero would
    // make React Query check without a pause while a cancelled attempt finishes.
    gcTime: 1000,
    mutationFn: (request: ConnectRequest) =>
      invoke<AccountsStatus>("mailAccount:connect", { ...request }),
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.accounts, status);
      void queryClient.invalidateQueries();
      toast.success(`Email connected for ${status.otherMail?.email ?? "your account"}`);
    },
    // An account change can replace the page that holds this form before the answer arrives.
    onError: (error, request) => {
      if (!mounted.current && !cancelled.current.has(request))
        toast.error(`Couldn't connect that email: ${errorMessage(error)}`);
    },
  });
  /** Stops an attempt that is still checking the servers. One already being saved finishes. */
  const cancel = () => {
    if (!mutation.isPending) return;
    cancelled.current.add(mutation.variables);
    void invoke("mailAccount:cancelConnect").catch(() => undefined);
  };
  return { ...mutation, cancel };
}

function FormRow({
  label,
  htmlFor,
  children,
}: {
  label: string;
  htmlFor: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <Label htmlFor={htmlFor} className="text-small text-secondary">
        {label}
      </Label>
      {children}
    </div>
  );
}

function ServerRow({
  id,
  label,
  value,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  value: ServerFields;
  onChange: (value: ServerFields) => void;
  disabled: boolean;
}) {
  return (
    <div className="flex items-end gap-2">
      <div className="min-w-0 flex-1">
        <FormRow label={`${label} server`} htmlFor={`${id}-host`}>
          <Input
            id={`${id}-host`}
            value={value.host}
            placeholder="mail.example.com"
            autoComplete="off"
            spellCheck={false}
            disabled={disabled}
            onChange={(event) => onChange({ ...value, host: event.target.value })}
          />
        </FormRow>
      </div>
      <div className="w-20 shrink-0">
        <FormRow label="Port" htmlFor={`${id}-port`}>
          <Input
            id={`${id}-port`}
            aria-label={`${label} port`}
            value={value.port}
            inputMode="numeric"
            autoComplete="off"
            disabled={disabled}
            onChange={(event) => onChange({ ...value, port: event.target.value })}
          />
        </FormRow>
      </div>
    </div>
  );
}

const sameAddress = (a: string, b: string | null | undefined) =>
  a.trim().toLowerCase() === b?.trim().toLowerCase();

/** Mounted only while open, so closing it also forgets the typed password. */
function MailAccountForm({
  connect,
  onClose,
}: {
  connect: ReturnType<typeof useConnectMailAccount>;
  onClose: () => void;
}) {
  const accounts = useAccounts().data;
  const saved = accounts?.otherMail;
  const id = React.useId();
  const [email, setEmail] = React.useState(saved?.email ?? "");
  const [password, setPassword] = React.useState("");
  // Null until edited, so they follow the provider or the saved account.
  const [picked, setPicked] = React.useState<MailProviderId | null>(null);
  const [usernameEdit, setUsername] = React.useState<string | null>(null);
  const [imapEdit, setImapEdit] = React.useState<ServerFields | null>(null);
  const [smtpEdit, setSmtpEdit] = React.useState<ServerFields | null>(null);
  const [showServers, setShowServers] = React.useState(false);

  // A saved account's servers are only for its own address. Another address's password must
  // never go to them.
  const kept = saved?.provider && !picked && sameAddress(email, saved.email) ? saved : null;
  const provider = picked
    ? mailProvider(picked)
    : kept?.provider
      ? mailProvider(kept.provider)
      : providerForEmail(email);
  const imap = imapEdit ?? serverFields(kept?.imap ?? provider?.imap, 993);
  const smtp = smtpEdit ?? serverFields(kept?.smtp ?? provider?.smtp, 465);
  const username = usernameEdit ?? kept?.username ?? "";
  const editServers = (edit: { imap?: ServerFields; smtp?: ServerFields; username?: string }) => {
    // Typing servers settles the provider, so a later look at the address can't replace them.
    setPicked(provider?.id ?? null);
    setImapEdit(edit.imap ?? imap);
    setSmtpEdit(edit.smtp ?? smtp);
    setUsername(edit.username ?? username);
  };
  const unsupported = unsupportedMail(email, [imap.host, smtp.host]);
  const gmailWaits = !saved?.email && (accounts?.gmail.connected || accounts?.gmail.rejected);
  const ready = Boolean(
    provider &&
    email.trim() &&
    password.trim() &&
    imap.host.trim() &&
    smtp.host.trim() &&
    !unsupported,
  );

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!provider || !ready || connect.isPending) return;
        connect.mutate(
          {
            provider: provider.id,
            email,
            password,
            username,
            imap: toServer(imap),
            smtp: toServer(smtp),
          },
          { onSuccess: onClose },
        );
      }}
    >
      <DialogBody
        className="text-regular text-secondary"
        maxHeight={connect.isError ? "45vh" : undefined}
      >
        <FormRow label="Email address" htmlFor={`${id}-email`}>
          <Input
            id={`${id}-email`}
            type="email"
            value={email}
            placeholder="you@example.com"
            autoComplete="off"
            spellCheck={false}
            disabled={connect.isPending}
            autoFocus
            onChange={(event) => {
              const next = event.target.value;
              if (sameAddress(email, saved?.email) && !sameAddress(next, saved?.email)) {
                setPicked(null);
                setImapEdit(null);
                setSmtpEdit(null);
                setUsername(null);
              }
              setEmail(next);
            }}
          />
        </FormRow>
        <FormRow label="Email provider" htmlFor={`${id}-provider`}>
          <Select
            value={provider?.id ?? ""}
            disabled={connect.isPending}
            onValueChange={(next) => {
              setPicked(next as MailProviderId);
              setImapEdit(null);
              setSmtpEdit(null);
              setUsername(null);
              setShowServers(false);
              connect.reset();
            }}
          >
            <SelectTrigger id={`${id}-provider`} className="w-full justify-between text-primary">
              <SelectValue placeholder="Choose your provider" />
            </SelectTrigger>
            <SelectContent>
              {MAIL_PROVIDERS.map((option) => (
                <SelectItem key={option.id} value={option.id}>
                  {option.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </FormRow>
        {unsupported ? (
          <Callout color="orange" role="alert">
            {unsupported}
          </Callout>
        ) : null}
        {provider && !unsupported ? (
          <>
            <p className="text-small">
              {provider.help}
              {provider.helpUrl ? (
                <>
                  {" "}
                  <button
                    type="button"
                    className="text-accent underline underline-offset-2"
                    onClick={() => void openExternal(provider.helpUrl!)}
                  >
                    {provider.name} help
                  </button>
                </>
              ) : null}
            </p>
            <FormRow label={provider.passwordLabel} htmlFor={`${id}-password`}>
              <Input
                id={`${id}-password`}
                type="password"
                value={password}
                autoComplete="off"
                spellCheck={false}
                disabled={connect.isPending}
                onChange={(event) => setPassword(event.target.value)}
              />
            </FormRow>
          </>
        ) : null}
        {provider && (showServers || provider.id === "other") ? (
          <>
            <ServerRow
              id={`${id}-imap`}
              label="Incoming (IMAP)"
              value={imap}
              onChange={(value) => editServers({ imap: value })}
              disabled={connect.isPending}
            />
            <ServerRow
              id={`${id}-smtp`}
              label="Outgoing (SMTP)"
              value={smtp}
              onChange={(value) => editServers({ smtp: value })}
              disabled={connect.isPending}
            />
            <FormRow label="Username, if it isn’t the email address" htmlFor={`${id}-username`}>
              <Input
                id={`${id}-username`}
                value={username}
                autoComplete="off"
                spellCheck={false}
                disabled={connect.isPending}
                onChange={(event) => editServers({ username: event.target.value })}
              />
            </FormRow>
          </>
        ) : provider && !unsupported ? (
          <button
            type="button"
            className="block text-small text-accent underline underline-offset-2"
            onClick={() => setShowServers(true)}
          >
            Change server settings
          </button>
        ) : null}
        {gmailWaits ? (
          <Callout color="blue">
            DayBoard shows one inbox at a time. This one replaces Gmail until you disconnect it, and
            emails you snoozed in Gmail wait until then.
          </Callout>
        ) : null}
        <p className="text-small">
          The password is stored encrypted in your Mac’s Keychain, and your mail goes straight from
          your provider to this Mac.
        </p>
      </DialogBody>
      {/* Outside the scrolling fields, so it's in view wherever they are scrolled to. */}
      {connect.isError ? (
        <div className="shrink-0 px-4 py-3">
          <Callout color="red" role="alert">
            {errorMessage(connect.error)}
          </Callout>
        </div>
      ) : null}
      <DialogFooter className="justify-end gap-2">
        <Button type="button" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="accent" disabled={!ready || connect.isPending}>
          {connect.isPending ? "Checking…" : "Connect Email"}
        </Button>
      </DialogFooter>
    </form>
  );
}

/** A button that opens the form for an email account other than Gmail. */
export function MailAccountConnect({
  label = "Use Another Email Account",
  size,
  variant,
}: {
  label?: string;
  size?: ButtonProps["size"];
  variant?: ButtonProps["variant"];
}) {
  const [open, setOpen] = React.useState(false);
  const connect = useConnectMailAccount();
  const close = () => {
    connect.cancel();
    connect.reset();
    setOpen(false);
  };
  return (
    <>
      <Button size={size} variant={variant} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={(next) => (next ? setOpen(true) : close())}>
        <DialogContent showCloseButton data-testid="mail-account-connect">
          <DialogHeader>
            <DialogTitle variant="heading2">Connect Email</DialogTitle>
            <DialogDescription>
              Use an email account that isn’t Gmail. DayBoard reads and sends with it the way Apple
              Mail does.
            </DialogDescription>
          </DialogHeader>
          <MailAccountForm connect={connect} onClose={close} />
        </DialogContent>
      </Dialog>
    </>
  );
}
