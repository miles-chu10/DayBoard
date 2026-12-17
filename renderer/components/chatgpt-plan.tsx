import { useState } from "react";
import { Button, Callout, Dialog, Text, toast } from "@renderer/ui";
import type { ChatGPTState } from "../../shared/chatgpt";
import { useChatGPTAccountChange, useChatGPTState } from "../lib/chatgpt";
import { planWelcomeProfile } from "../lib/chatgpt-usage";
import { errorMessage, invoke, openSettings } from "../lib/ipc";
import { readStored, writeStored } from "../lib/storage";
import { ProviderMark } from "./provider-logo";

export function ChatGPTManageUsage({ primary = false }: { primary?: boolean }) {
  return (
    <Button asChild size="small" variant={primary ? "accent" : "transparent"}>
      <a
        href="https://chatgpt.com/settings/usage"
        onClick={(event) => {
          event.preventDefault();
          void invoke("chatgpt:manageUsage").catch((error) => toast.error(errorMessage(error)));
        }}
      >
        Manage usage
      </a>
    </Button>
  );
}

export function ChatGPTUsageLimit() {
  return (
    <Callout
      color="orange"
      role="alert"
      aria-label="ChatGPT usage limit reached"
      className="flex-wrap"
      icon={<ProviderMark provider="chatgpt" className="size-4" />}
      actions={<ChatGPTManageUsage primary />}
    >
      <Text variant="small-strong" className="block">
        ChatGPT usage limit reached
      </Text>
      <Text variant="small">Review your plan or DayBoard’s limit in ChatGPT settings.</Text>
    </Callout>
  );
}

const welcomeKey = (id: string) => `chatgpt-plan-welcome:${id}`;

export function ChatGPTPlanWelcome({ state }: { state: ChatGPTState | undefined }) {
  const [acknowledged, setAcknowledged] = useState<string[]>([]);
  const id = planWelcomeProfile(
    state,
    (profile) =>
      acknowledged.includes(profile) ||
      readStored(welcomeKey(profile), (value): value is true => value === true) === true,
  );

  function dismiss() {
    if (!id) return;
    setAcknowledged((previous) => [...previous, id]);
    try {
      writeStored(welcomeKey(id), true);
    } catch {
      // The dialog can still be dismissed when local storage is unavailable.
    }
  }

  return (
    <Dialog
      open={Boolean(id)}
      onOpenChange={(open) => {
        if (!open) dismiss();
      }}
      title="Your ChatGPT plan is connected"
      description="Eligible AI requests use your ChatGPT plan when you choose ChatGPT as the provider. You can review plan usage and limits in ChatGPT settings."
      onConfirm={dismiss}
      confirmLabel="Got it"
      hideCancel
    >
      <ChatGPTManageUsage />
    </Dialog>
  );
}

export function ChatGPTOnboarding() {
  const state = useChatGPTState();
  const change = useChatGPTAccountChange();
  const connecting = state.data?.status === "connecting";
  const ready = state.data?.status === "connected" && state.data.sharing;
  return (
    <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-control-subtle p-2">
      <ChatGPTPlanWelcome state={state.data} />
      <div>
        <Text variant="small-strong" className="block">
          Use your ChatGPT plan
        </Text>
        <Text variant="small" color="secondary">
          {ready
            ? "Connected. Choose ChatGPT in AI Settings when you’re ready."
            : connecting
              ? "Finish signing in in your browser."
              : "Use your plan or credits for eligible AI requests."}
        </Text>
      </div>
      {ready ? (
        <Button size="small" onClick={() => void openSettings("ai")}>
          AI Settings
        </Button>
      ) : (
        <Button
          size="small"
          disabled={state.isPending || change.isPending}
          onClick={() =>
            change.mutate(
              connecting
                ? { channel: "chatgpt:cancelSignIn" }
                : { channel: "chatgpt:signIn", payload: {} },
            )
          }
        >
          {connecting ? null : <ProviderMark provider="chatgpt" className="size-3.5" />}
          {connecting ? "Cancel sign-in" : "Continue with ChatGPT"}
        </Button>
      )}
    </div>
  );
}
