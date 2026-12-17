import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Button, Field, FieldSet, Status, Text, toast } from "@renderer/ui";
import type { AppSettings } from "@main/shared-types";
import type { ChatGPTState } from "../../shared/chatgpt";
import { ProviderMark } from "../components/provider-logo";
import { chatgptStateKey, useChatGPTModels, useChatGPTState } from "../lib/chatgpt";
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
  const client = useQueryClient();
  const stateQuery = useChatGPTState();
  const state = stateQuery.data;
  const models = useChatGPTModels();
  const change = useMutation({
    mutationFn: ({ channel, payload }: { channel: string; payload?: unknown }) =>
      invoke<ChatGPTState>(channel, payload),
    onSuccess: (next) => {
      client.setQueryData(chatgptStateKey, next);
      void client.resetQueries({ queryKey: ["chatgpt-models"] });
      void client.invalidateQueries({ queryKey: ["ai-availability"] });
    },
    onError: (error) => toast.error(errorMessage(error)),
  });
  const test = useMutation({
    mutationFn: () => invoke("chatgpt:test"),
    onSuccess: () => toast.success("ChatGPT completed a test response using your plan"),
    onError: (error) => toast.error(errorMessage(error)),
  });
  const manage = useMutation({
    mutationFn: () => invoke("chatgpt:manageUsage"),
    onError: (error) => toast.error(errorMessage(error)),
  });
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
      title="ChatGPT"
      description="Connect your ChatGPT account and choose whether DayBoard can use your plan."
    >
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
                  : "Not signed in"}
          </Status>
          {active?.email ? (
            <Text variant="small" className="break-all">
              {active.email}
            </Text>
          ) : null}
          {connected && state.sharing ? (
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
              {connected ? (
                <Button
                  size="small"
                  disabled={busy}
                  onClick={() => change.mutate({ channel: "chatgpt:disconnect" })}
                >
                  Sign out
                </Button>
              ) : null}
            </>
          )}
          <Button size="small" disabled={manage.isPending} onClick={() => manage.mutate()}>
            Manage usage
          </Button>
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
            <Button size="small" disabled={busy || connecting} onClick={() => test.mutate()}>
              {test.isPending ? "Testing…" : "Test ChatGPT"}
            </Button>
          </Field>
        </>
      ) : null}
    </FieldSet>
  );
}
