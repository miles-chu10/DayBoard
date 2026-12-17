import { useMutation } from "@tanstack/react-query";
import { Button, Field, FieldSet, Status, Text, toast } from "@renderer/ui";
import type { AppSettings } from "@main/shared-types";
import {
  ChatGPTManageUsage,
  ChatGPTPlanWelcome,
  ChatGPTUsageLimit,
} from "../components/chatgpt-plan";
import { ProviderMark } from "../components/provider-logo";
import { useChatGPTAccountChange, useChatGPTModels, useChatGPTState } from "../lib/chatgpt";
import { isChatGPTUsageLimit, usesChatGPTPlan } from "../lib/chatgpt-usage";
import { errorMessage, invoke } from "../lib/ipc";
import { SettingSelect } from "./setting-select";

const DEFAULT_MODEL = "__recommended";

export function ChatGPTAccountSettings({
  settings,
  edit,
}: {
  settings: AppSettings;
  edit: (recipe: (draft: AppSettings) => void) => void;
}) {
  const stateQuery = useChatGPTState();
  const state = stateQuery.data;
  const models = useChatGPTModels();
  const change = useChatGPTAccountChange();
  const test = useMutation({
    mutationFn: (_sessionRevision: number | undefined) => invoke("chatgpt:test"),
    onSuccess: () => toast.success("ChatGPT completed a test response using your plan"),
    onError: (error) => {
      if (!isChatGPTUsageLimit("chatgpt", errorMessage(error))) toast.error(errorMessage(error));
    },
  });
  const usageLimit =
    test.isError &&
    test.variables === state?.sessionRevision &&
    isChatGPTUsageLimit("chatgpt", errorMessage(test.error));
  const connecting = state?.status === "connecting";
  const connected = state?.status === "connected";
  const busy = change.isPending || test.isPending;
  const active = state?.profiles.find((profile) => profile.id === state.activeProfileId);
  const message = stateQuery.isError ? errorMessage(stateQuery.error) : state?.error;
  const choices = [
    { value: DEFAULT_MODEL, label: "Recommended for this account" },
    ...(models.data ?? []).map((model) => ({ value: model.id, label: model.name })),
    ...(settings.ai.chatgptModel &&
    !models.data?.some((model) => model.id === settings.ai.chatgptModel)
      ? [{ value: settings.ai.chatgptModel, label: `${settings.ai.chatgptModel} (unavailable)` }]
      : []),
  ];

  return (
    <FieldSet
      title="Use your ChatGPT plan"
      description="Use your ChatGPT plan or credits for eligible AI requests. DayBoard Pro is separate."
    >
      <ChatGPTPlanWelcome state={state} />
      <Field orientation="vertical" label="ChatGPT account" error={message}>
        <div className="flex flex-wrap items-center gap-2" aria-live="polite">
          <Status
            variant={
              stateQuery.isPending || connecting ? "loading" : connected ? "success" : "neutral"
            }
          >
            {stateQuery.isPending
              ? "Checking…"
              : connecting
                ? "Signing in…"
                : connected
                  ? "Connected"
                  : state?.status === "reauth-required"
                    ? "ChatGPT sign-in required"
                    : "ChatGPT account disconnected"}
          </Status>
          {active?.email ? (
            <Text variant="small" className="break-all">
              {active.email}
            </Text>
          ) : null}
          {usesChatGPTPlan(
            settings.ai.provider,
            settings.ai.enabled && settings.ai.providerChosen,
            state,
          ) ? (
            <Text variant="small" color="secondary">
              Using ChatGPT plan
            </Text>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {connecting ? (
            <>
              <Text variant="small" color="secondary">
                Finish signing in in your browser.
              </Text>
              <Button
                size="small"
                disabled={change.isPending}
                onClick={() => change.mutate({ channel: "chatgpt:cancelSignIn" })}
              >
                Cancel sign-in
              </Button>
            </>
          ) : (
            <>
              <Button
                aria-label={connected ? "Sign in again" : "Continue with ChatGPT"}
                size="small"
                disabled={busy || stateQuery.isPending}
                onClick={() => change.mutate({ channel: "chatgpt:signIn", payload: {} })}
              >
                <ProviderMark provider="chatgpt" className="size-3.5" />
                {connected ? "Sign in again" : "Continue with ChatGPT"}
              </Button>
              {state?.profiles.length ? (
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() =>
                    change.mutate({ channel: "chatgpt:signIn", payload: { newAccount: true } })
                  }
                >
                  Add account
                </Button>
              ) : null}
              {state?.canDisconnect ? (
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => {
                    test.reset();
                    change.mutate({ channel: "chatgpt:disconnect" });
                  }}
                >
                  Sign out
                </Button>
              ) : null}
            </>
          )}
          {connected ? <ChatGPTManageUsage /> : null}
        </div>
        {connected && !state.sharing ? (
          <Text variant="small" color="secondary">
            ChatGPT plan usage is not enabled. Manage access in ChatGPT, then sign in again.
          </Text>
        ) : null}
      </Field>
      {state && state.profiles.length > 1 ? (
        <Field label="Saved account">
          <SettingSelect
            label="Saved ChatGPT account"
            value={state.activeProfileId ?? "__choose"}
            disabled={busy || connecting}
            options={[
              ...(!state.activeProfileId
                ? [{ value: "__choose", label: "Choose an account" }]
                : []),
              ...state.profiles.map((profile) => ({
                value: profile.id,
                label: `${profile.label}${profile.email ? ` · ${profile.email}` : ""}`,
                sublabel: profile.pending
                  ? "Finish sign-in"
                  : profile.connected
                    ? "Connected"
                    : "Signed out",
              })),
            ]}
            onChange={(id) => {
              test.reset();
              const profile = state.profiles.find((entry) => entry.id === id);
              change.mutate(
                profile?.pending
                  ? { channel: "chatgpt:signIn", payload: { profileId: id } }
                  : { channel: "chatgpt:selectProfile", payload: { id } },
              );
            }}
          />
        </Field>
      ) : null}
      {connected && state.sharing ? (
        <>
          <Field label="Model" error={models.isError ? errorMessage(models.error) : undefined}>
            <div className="flex items-center gap-2">
              <SettingSelect
                label="ChatGPT plan model"
                value={settings.ai.chatgptModel || DEFAULT_MODEL}
                options={choices}
                disabled={models.isPending || busy}
                onChange={(value) =>
                  edit((draft) => {
                    draft.ai.chatgptModel = value === DEFAULT_MODEL ? "" : value;
                  })
                }
              />
              <Button
                size="small"
                disabled={models.isFetching || busy}
                onClick={() => void models.refetch()}
              >
                Refresh
              </Button>
            </div>
          </Field>
          <Field
            label="Test connection"
            description="Sends a small test request using your ChatGPT plan."
          >
            <Button
              size="small"
              disabled={busy || connecting}
              onClick={() => test.mutate(state.sessionRevision)}
            >
              {test.isPending ? "Testing…" : "Test ChatGPT"}
            </Button>
            {usageLimit ? <ChatGPTUsageLimit /> : null}
          </Field>
        </>
      ) : null}
    </FieldSet>
  );
}
