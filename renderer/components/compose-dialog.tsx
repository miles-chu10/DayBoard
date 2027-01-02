import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Dialog, Field, FieldGroup, Input, Text, Textarea, toast } from "@renderer/ui";
import type {
  AccountsStatus,
  MailSendRequest,
  MailSendResult,
  MailSendTicket,
} from "@main/shared-types";

import { errorMessage, invoke } from "../lib/ipc";
import { mailScope } from "../lib/mail-account";
import { queryKeys } from "../lib/queries";

export interface ComposeDraft {
  /** Set for a reply: the message it answers. */
  replyToId?: string;
  /** Shown instead of the To field for a reply, e.g. "Reply to Sam Patel". */
  heading?: string;
  to: string;
  cc: string;
  subject: string;
  body: string;
  /** The account this was written in; a draft never goes out from another one. */
  scope?: string;
}

type SendMail = (request: MailSendRequest, restore: () => void) => Promise<void>;

const ComposeContext = createContext<{
  openCompose: (draft?: Partial<ComposeDraft>, options?: { recovered?: boolean }) => void;
  sendMail: SendMail;
}>({ openCompose: () => {}, sendMail: async () => {} });

export function useCompose() {
  return useContext(ComposeContext);
}

const EMPTY: ComposeDraft = { to: "", cc: "", subject: "", body: "" };

/** `id` replaces the "Sending…" toast, whose Undo no longer applies. */
function toastSent(refused: string[] | undefined, id?: string | number) {
  if (!refused?.length) {
    toast.success("Sent", { id, duration: 2500 });
    return;
  }
  toast.warning(`Sent, but not to ${refused.join(", ")}`, {
    id,
    description: `Your email server refused ${refused.length > 1 ? "those addresses" : "that address"}. Everyone else got it.`,
    action: undefined,
    duration: 15_000,
  });
}

/**
 * New emails and the shared send path. A held send shows a toast with Undo; undoing (or a failed
 * send) reopens the message here so nothing typed is lost.
 */
export function ComposeProvider({ children }: { children: ReactNode }) {
  const [draft, setDraft] = useState<ComposeDraft | null>(null);
  const [generation, setGeneration] = useState(0);
  const activeDraft = useRef(false);
  const waitingDrafts = useRef<ComposeDraft[]>([]);
  const tickets = useRef(new Map<string, { toastId: string | number; restore: () => void }>());
  const queryClient = useQueryClient();
  const currentScope = () =>
    mailScope(
      queryClient.getQueryData<AccountsStatus>(queryKeys.accounts),
      queryClient.getQueryData<string>(queryKeys.agendaScope),
    );

  function openCompose(next?: Partial<ComposeDraft>, options?: { recovered?: boolean }) {
    const opened = { ...EMPTY, ...next, scope: next?.scope ?? currentScope() };
    if (activeDraft.current) {
      // Never replace the email being written. A blank request has nothing worth queueing.
      const hasContent = Boolean(opened.to || opened.cc || opened.subject || opened.body);
      if (hasContent) waitingDrafts.current.push(opened);
      toast(
        options?.recovered
          ? "Draft recovered. Finish the current email to open it."
          : hasContent
            ? "Finish the current email to open the next one."
            : "Finish or close the current email first.",
      );
      return;
    }
    activeDraft.current = true;
    setDraft(opened);
    setGeneration((value) => value + 1);
  }

  useEffect(
    () =>
      window.dayboard.ipc.onNotification("mail:sendResult", (value) => {
        const result = value as MailSendResult;
        const ticket = tickets.current.get(result.id);
        if (!ticket) return;
        tickets.current.delete(result.id);
        if (result.ok) {
          toastSent(result.refused, ticket.toastId);
          return;
        }
        // Reopen it straight away: the text lives nowhere else once this toast is gone.
        toast.error(`Couldn't send: ${result.error}`, { id: ticket.toastId });
        ticket.restore();
      }),
    [],
  );

  const sendMail: SendMail = async (request, restore) => {
    const ticket = await invoke<MailSendTicket>("mail:send", request);
    if (!ticket.held) {
      toastSent(ticket.refused);
      return;
    }
    const toastId = toast("Sending…", {
      duration: Math.max(1000, ticket.sendAt - Date.now()) + 4000,
      action: {
        label: "Undo",
        onClick: () => {
          void invoke<{ cancelled: boolean }>("mail:cancelSend", {
            id: ticket.id,
          }).then(
            ({ cancelled }) => {
              if (!cancelled) {
                toast("It was already sent.");
                return;
              }
              tickets.current.delete(ticket.id);
              toast("Send cancelled", { id: toastId, duration: 2500 });
              restore();
            },
            (error: unknown) => toast.error(`Couldn't undo: ${errorMessage(error)}`),
          );
        },
      },
    });
    tickets.current.set(ticket.id, { toastId, restore });
  };

  return (
    <ComposeContext.Provider value={{ openCompose, sendMail }}>
      {children}
      {draft ? (
        <ComposeDialog
          key={generation}
          initial={draft}
          onClose={() => {
            activeDraft.current = false;
            setDraft(null);
            const next = waitingDrafts.current.shift();
            if (next) openCompose(next);
          }}
          sendMail={sendMail}
          reopen={openCompose}
          currentScope={currentScope}
        />
      ) : null}
    </ComposeContext.Provider>
  );
}

function ComposeDialog({
  initial,
  onClose,
  sendMail,
  reopen,
  currentScope,
}: {
  initial: ComposeDraft;
  onClose: () => void;
  sendMail: SendMail;
  reopen: (draft: ComposeDraft, options?: { recovered?: boolean }) => void;
  currentScope: () => string | undefined;
}) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const sending = useRef(false);
  const [busy, setBusy] = useState(false);
  const reply = Boolean(value.replyToId);
  const set = (key: keyof ComposeDraft) => (text: string) =>
    setValue((current) => ({ ...current, [key]: text }));

  async function send() {
    if (sending.current || !value.body.trim() || (!reply && !value.to.trim())) return;
    const current = currentScope();
    const expectedScope = value.scope ?? current;
    if (!expectedScope) {
      setError("Your account is still loading. Try again in a moment.");
      return;
    }
    if (current && current !== expectedScope) {
      if (reply) {
        setError(
          "This reply was started in a different email account. Switch back to that account to send it.",
        );
        return;
      }
      // Sending from the new account has to be a deliberate second press.
      setValue((draft) => ({ ...draft, scope: current }));
      setError(
        "Your email account changed while you were writing. Press Send again to send this from the account that's connected now.",
      );
      return;
    }
    sending.current = true;
    setBusy(true);
    setError(null);
    const request: MailSendRequest = value.replyToId
      ? {
          kind: "reply",
          id: value.replyToId,
          body: value.body,
          cc: value.cc || undefined,
          expectedScope,
        }
      : {
          kind: "new",
          to: value.to,
          subject: value.subject,
          body: value.body,
          cc: value.cc || undefined,
          expectedScope,
        };
    try {
      const snapshot = { ...value, scope: expectedScope };
      await sendMail(request, () => reopen(snapshot, { recovered: true }));
      if (alive.current) onClose();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && !sending.current && onClose()}
      size="large"
      title={value.heading ?? "New Email"}
      description={reply ? value.subject : undefined}
      confirmLabel="Send"
      confirmDisabled={busy || !value.body.trim() || (!reply && !value.to.trim())}
      onConfirm={send}
    >
      <div
        className="flex flex-col gap-3"
        onKeyDown={(event) => {
          if (event.key === "Enter" && event.metaKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void send();
          }
        }}
      >
        <FieldGroup>
          {reply ? null : (
            <Field label="To">
              <Input
                disabled={busy}
                aria-label="To"
                autoFocus
                value={value.to}
                onChange={(event) => set("to")(event.target.value)}
                placeholder="name@example.com, another@example.com"
              />
            </Field>
          )}
          <Field label="Cc">
            <Input
              disabled={busy}
              aria-label="Cc"
              value={value.cc}
              onChange={(event) => set("cc")(event.target.value)}
              placeholder="Optional"
            />
          </Field>
          {reply ? null : (
            <Field label="Subject">
              <Input
                disabled={busy}
                aria-label="Subject"
                value={value.subject}
                onChange={(event) => set("subject")(event.target.value)}
              />
            </Field>
          )}
        </FieldGroup>
        <Textarea
          disabled={busy}
          aria-label="Message"
          autoFocus={reply}
          className="min-h-48 max-h-96"
          value={value.body}
          onChange={(event) => set("body")(event.target.value)}
          placeholder="Write your message…"
        />
        {error ? (
          <Text variant="small" color="red" role="alert">
            {error}
          </Text>
        ) : (
          <Text variant="small" color="tertiary">
            ⌘↩ sends. You can undo for a few seconds after sending.
          </Text>
        )}
      </div>
    </Dialog>
  );
}
