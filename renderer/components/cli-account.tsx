import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Status, toast } from "@renderer/ui";
import type { CliProviderId, CliSignInStart, ProviderStatus } from "@main/shared-types";

import { errorMessage, invoke, openExternal } from "../lib/ipc";
import { aiAvailabilityKey, codexModelsKey } from "../lib/ai-models";
import { canStartCliSignIn, providerIndicator } from "../lib/onboarding";
import { PROVIDER_LABEL } from "../lib/settings";

export const providerStatusKey = (provider: CliProviderId | undefined) =>
  ["provider-status", provider] as const;
const CODEX_SETUP_URL = "https://learn.chatgpt.com/docs/codex/cli";

function readProviderStatus(provider: CliProviderId | undefined) {
  return invoke<ProviderStatus>("ai:providerStatus", { provider, verify: false }).catch(
    (error: unknown): ProviderStatus => {
      if (provider !== "codex") throw error;
      return { ok: false, reason: "failed", message: errorMessage(error) };
    },
  );
}

const signInKey = (provider: CliProviderId) => ["cli-sign-in", provider] as const;

/** Whether a provider's command-line tool is installed and signed in, without sending a request. */
export function useProviderStatus(provider: CliProviderId | undefined) {
  return useQuery({
    queryKey: providerStatusKey(provider),
    queryFn: () => readProviderStatus(provider),
    enabled: provider !== undefined,
    staleTime: 60_000,
  });
}

/** "Sign in with ChatGPT" is the label OpenAI's own sign-in uses; the others sign in to their app. */
export function signInLabel(provider: CliProviderId): string {
  return provider === "codex" ? "Sign in with ChatGPT" : "Sign in";
}

/**
 * Starts the provider's own browser sign-in through its command-line tool, and keeps a sign-in
 * that is waiting on the browser in the query cache until the tool reports it finished.
 */
export function useCliSignIn(provider: CliProviderId) {
  const queryClient = useQueryClient();
  const key = signInKey(provider);
  const waiting = useQuery<CliSignInStart | null>({
    queryKey: key,
    queryFn: () => null,
    initialData: null,
    staleTime: Infinity,
  }).data;

  const start = useMutation({
    mutationFn: () => invoke<CliSignInStart>("ai:cliSignIn", { provider }),
    onSuccess: (result) => {
      if (result.kind === "browser") {
        queryClient.setQueryData(key, result);
      } else if (result.kind === "terminal") {
        toast(`Finish signing in to ${PROVIDER_LABEL[provider]} in Terminal`, {
          description:
            provider === "codex"
              ? "Then come back and choose Check again."
              : "Then come back and choose Test.",
        });
      } else {
        void queryClient.invalidateQueries({ queryKey: providerStatusKey(provider) });
        if (provider === "codex") {
          void queryClient.invalidateQueries({ queryKey: aiAvailabilityKey });
          void queryClient.invalidateQueries({ queryKey: codexModelsKey });
        }
        toast.success(`Signed in to ${PROVIDER_LABEL[provider]}`);
      }
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const cancel = () => {
    queryClient.setQueryData(key, null);
    void invoke("ai:cliSignInCancel", { provider }).catch(() => undefined);
  };

  return { waiting, start, cancel };
}

/**
 * Status pill and actions for one subscription account: sign in, test, or cancel a sign-in.
 * `hideStatus` leaves the pill to a status shown elsewhere, except while a sign-in is waiting.
 */
export function CliAccountControls({
  provider,
  hideStatus = false,
}: {
  provider: CliProviderId;
  hideStatus?: boolean;
}) {
  const queryClient = useQueryClient();
  const status = useProviderStatus(provider);
  const { waiting, start, cancel } = useCliSignIn(provider);
  const verify = useMutation({
    mutationFn: () =>
      provider === "codex"
        ? invoke<ProviderStatus>("ai:providerStatus", { provider, verify: false, recheck: true })
        : invoke<ProviderStatus>("ai:providerStatus", { provider, verify: true }),
    onSuccess: (result) => {
      if (provider === "codex") return; // ai:codexStatusChecked updates every window.
      queryClient.setQueryData(providerStatusKey(provider), result);
      if (result.ok) toast.success(`${PROVIDER_LABEL[provider]} is signed in and ready`);
      else toast.error(result.message);
    },
    onError: (error) => toast.error(errorMessage(error)),
  });

  const current = status.data;
  if (waiting) {
    return (
      <div className="flex shrink-0 items-center gap-2">
        <Status variant="loading">Finish in your browser…</Status>
        {waiting.kind === "browser" && waiting.url ? (
          <Button
            size="small"
            variant="transparent"
            onClick={() => void openExternal(waiting.url as string)}
          >
            Open page
          </Button>
        ) : null}
        <Button size="small" onClick={cancel}>
          Cancel
        </Button>
      </div>
    );
  }

  const indicator =
    start.isPending || verify.isPending
      ? {
          variant: "loading" as const,
          text: start.isPending ? "Opening…" : provider === "codex" ? "Checking…" : "Testing…",
        }
      : providerIndicator(status.isPending ? undefined : current);
  const missing = current?.ok === false && current.reason === "missing";
  const showSignIn = canStartCliSignIn(provider, current);
  const showTest = provider !== "codex" && (current?.ok === true || current?.reason === "failed");
  const busy = start.isPending || verify.isPending || status.isFetching;

  return (
    <div
      className={
        hideStatus
          ? "flex flex-wrap items-center gap-2"
          : "flex max-w-[50%] shrink-0 flex-wrap items-center justify-end gap-2"
      }
    >
      {hideStatus ? null : <Status variant={indicator.variant}>{indicator.text}</Status>}
      {provider === "codex" && missing ? (
        <Button
          size="small"
          variant="transparent"
          onClick={() => void openExternal(CODEX_SETUP_URL)}
        >
          Codex setup guide
        </Button>
      ) : null}
      {showSignIn ? (
        <Button
          size="small"
          variant={current?.ok ? "filled" : "accent"}
          onClick={() => start.mutate()}
          disabled={busy}
        >
          {signInLabel(provider)}
        </Button>
      ) : null}
      {provider === "codex" || showTest ? (
        <Button size="small" onClick={() => verify.mutate()} disabled={busy}>
          {provider === "codex" ? "Check again" : "Test"}
        </Button>
      ) : null}
    </div>
  );
}
