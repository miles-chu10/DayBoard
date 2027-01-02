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
  const mounted = React.useRef(true);
  React.useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return useMutation({
    mutationFn: (request: ConnectRequest) =>
      invoke<AccountsStatus>("mailAccount:connect", { ...request }),
    onSuccess: (status) => {
      queryClient.setQueryData(queryKeys.accounts, status);
      void queryClient.invalidateQueries();
      toast.success(`Email connected for ${status.otherMail?.email ?? "your account"}`);
    },
    // An account change can replace the page that holds this form before the answer arrives.
    onError: (error) => {
      if (!mounted.current) toast.error(`Couldn't connect that email: ${errorMessage(error)}`);
    },
  });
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

/** Mounted only while open, so closing it also forgets the typed password. */
function MailAccountForm({ onClose }: { onClose: () => void }) {
  const accounts = useAccounts().data;
  const connect = useConnectMailAccount();
  const saved = accounts?.otherMail;
  const id = React.useId();
  const [email, setEmail] = React.useState(saved?.email ?? "");
  const [picked, setPicked] = React.useState<MailProviderId | null>(saved?.provider ?? null);
  const [password, setPassword] = React.useState("");
  const [username, setUsername] = React.useState(saved?.username ?? "");
  // Null until edited, so the servers follow the provider.
  const [imapEdit, setImapEdit] = React.useState(() =>
    saved?.imap ? serverFields(saved.imap, 993) : null,
  );
  const [smtpEdit, setSmtpEdit] = React.useState(() =>
    saved?.smtp ? serverFields(saved.smtp, 465) : null,
  );
  const [showServers, setShowServers] = React.useState(false);

  const provider = picked ? mailProvider(picked) : providerForEmail(email);
  const imap = imapEdit ?? serverFields(provider?.imap, 993);
  const smtp = smtpEdit ?? serverFields(provider?.smtp, 465);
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
            onChange={(event) => setEmail(event.target.value)}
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
              onChange={(value) => {
                setPicked(provider.id);
                setImapEdit(value);
              }}
              disabled={connect.isPending}
            />
            <ServerRow
              id={`${id}-smtp`}
              label="Outgoing (SMTP)"
              value={smtp}
              onChange={(value) => {
                setPicked(provider.id);
                setSmtpEdit(value);
              }}
              disabled={connect.isPending}
            />
            <FormRow label="Username, if it isn’t the email address" htmlFor={`${id}-username`}>
              <Input
                id={`${id}-username`}
                value={username}
                autoComplete="off"
                spellCheck={false}
                disabled={connect.isPending}
                onChange={(event) => setUsername(event.target.value)}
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
  return (
    <>
      <Button size={size} variant={variant} onClick={() => setOpen(true)}>
        {label}
      </Button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent showCloseButton data-testid="mail-account-connect">
          <DialogHeader>
            <DialogTitle variant="heading2">Connect Email</DialogTitle>
            <DialogDescription>
              Use an email account that isn’t Gmail. DayBoard reads and sends with it the way Apple
              Mail does.
            </DialogDescription>
          </DialogHeader>
          <MailAccountForm onClose={() => setOpen(false)} />
        </DialogContent>
      </Dialog>
    </>
  );
}
