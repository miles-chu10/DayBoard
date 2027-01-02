import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Button,
  Callout,
  Field,
  FieldSet,
  Label,
  RadioGroup,
  RadioGroupItem,
  Status,
  Switch,
  Text,
  toast,
} from "@renderer/ui";
import type {
  AIFeature,
  AIProvider,
  AppSettings,
  ClaudeEffort,
  CliProviderId,
  CodexModelInfo,
} from "@main/shared-types";

import { effortOptions } from "../../shared/ai-effort";
import { GOOGLE_DATA_WITHHELD_NOTICE } from "../../shared/ai-google-data";
import { mayShareGoogleData } from "../lib/google-data";
import { AI_LANGUAGES, type AILanguage } from "../../shared/ai-language";
import { isAppStoreBuild } from "../../shared/app-store-build";
import {
  applyModelChoice,
  claudeSupportsFast,
  codexModel,
  modelChoices,
  savedModelEffort,
} from "../lib/model-choices";
import { errorMessage, invoke } from "../lib/ipc";
import { codexModelsKey, useClaudeModels, useCodexModels } from "../lib/ai-models";
import { AIConsentDialog } from "../components/ai-consent-dialog";
import { ProviderMark } from "../components/provider-logo";
import { providerReady } from "../lib/onboarding";
import { CliAccountControls, useProviderStatus } from "../components/cli-account";
import {
  API_KEY_PROVIDERS,
  PROVIDER_DETAIL,
  PROVIDER_LABEL,
  providerSetupLabel,
  SUBSCRIPTION_PROVIDERS,
  isApiKeyProvider,
  useSettingsEditor,
} from "../lib/settings";
import {
  ApiKeysSection,
  ApiModelField,
  GeminiModelField,
  useApiKeyStatuses,
  useApiModels,
} from "./provider-accounts";
import { EffortField } from "./effort-field";
import { chatGPTPreviewAvailable } from "../lib/chatgpt";
import { ChatGPTAccountSettings } from "./chatgpt-account";
import { SettingSelect } from "./setting-select";
import { MemorySettings, UsageSettings } from "./agent-settings";

const FEATURES: { feature: AIFeature; label: string; description: string }[] = [
  {
    feature: "briefing",
    label: "Daily briefing",
    description:
      "Summarize your schedule, due items, and inbox on Today. Reads up to five important emails beyond their preview.",
  },
  {
    feature: "autoBriefing",
    label: "Write briefing automatically",
    description: "Generate it the first time you open the dashboard each day.",
  },
  {
    feature: "prioritize",
    label: "Smart prioritization",
    description: "Rank tasks and reminders into what to do next.",
  },
  {
    feature: "triage",
    label: "Email triage",
    description: "Sort mail into needs reply, FYI, and ignorable.",
  },
  {
    feature: "replyDrafts",
    label: "Reply drafts",
    description: "Write email replies you can edit and save to Gmail.",
  },
  {
    feature: "capture",
    label: "Natural-language capture",
    description: "Turn a typed sentence into a task, reminder, or event.",
  },
  {
    feature: "assistant",
    label: "Assistant",
    description: "Chat about your day, with suggested items and MCP tools.",
  },
  {
    feature: "meetingPrep",
    label: "Meeting prep",
    description: "Prepare notes for events from related email and to-dos.",
  },
  {
    feature: "weeklyReview",
    label: "Weekly review",
    description: "Review what got done and plan next week.",
  },
];

type SettingsEdit = (recipe: (draft: AppSettings) => void) => void;

const PROVIDER_GROUPS: {
  title: string;
  description?: string;
  providers: readonly AIProvider[];
}[] = [
  // Signs in through the browser, so it needs none of the command-line tools below.
  { title: "ChatGPT plan", providers: ["chatgpt"] as const },
  {
    title: "Subscription accounts",
    description:
      "No API keys needed. Sign in opens your browser through each provider's official app on this Mac; DayBoard never sees your password.",
    providers: SUBSCRIPTION_PROVIDERS,
  },
  { title: "API keys", providers: API_KEY_PROVIDERS },
].filter((group) => group.providers.length > 0);

function isSubscriptionProvider(provider: AIProvider): provider is CliProviderId {
  return (SUBSCRIPTION_PROVIDERS as readonly string[]).includes(provider);
}

/** App Review 5.1.2(i): say which third-party AI receives personal data before it is sent. */
function aiSharingDisclosure(provider: AIProvider): string {
  return `When on, the tasks, email, events and notes each AI feature uses are sent to ${PROVIDER_LABEL[provider]} with your API key, and Assistant messages go to the provider you pick in the composer. Nothing is sent while this is off.`;
}

/** Shown before AI is turned on: Google's user data policy requires consent before Google data reaches an AI provider. */
function EnableAIField({ ai, edit }: { ai: AppSettings["ai"]; edit: SettingsEdit }) {
  const [confirming, setConfirming] = useState(false);
  const requiresCodex = !isAppStoreBuild && ai.providerChosen && ai.provider === "codex";
  const codexStatus = useProviderStatus(requiresCodex ? "codex" : undefined);
  const ready =
    !requiresCodex || (!codexStatus.isFetching && providerReady("codex", codexStatus.data));
  const setEnabled = (enabled: boolean) =>
    edit((draft) => {
      draft.ai.enabled = enabled;
    });

  return (
    <Field
      label="Enable AI"
      description={
        !ai.providerChosen
          ? "Choose a provider below before enabling AI."
          : !ai.enabled && !ready
            ? "Finish setting up ChatGPT via Codex below before enabling AI."
            : isAppStoreBuild
              ? aiSharingDisclosure(ai.provider)
              : "Turn off to hide every AI feature in the dashboard."
      }
    >
      <Switch
        checked={ai.enabled}
        disabled={!ai.providerChosen || (!ai.enabled && !ready)}
        onCheckedChange={(checked) => (checked ? setConfirming(true) : setEnabled(false))}
        aria-label="Enable AI"
      />
      <AIConsentDialog
        open={confirming}
        onOpenChange={setConfirming}
        provider={ai.provider}
        onConfirm={() => {
          if (ready) setEnabled(true);
        }}
      />
    </Field>
  );
}

/** A subscription provider's line under its name: what it uses, and which account or problem. */
function SubscriptionDetail({ provider }: { provider: CliProviderId }) {
  const status = useProviderStatus(provider).data;
  const text =
    status?.ok && status.account
      ? `Signed in as ${status.account}. ${PROVIDER_DETAIL[provider]}`
      : status && !status.ok && status.reason !== "not-logged-in"
        ? status.message
        : PROVIDER_DETAIL[provider];
  return (
    <Text variant="small" color="tertiary">
      {text}
    </Text>
  );
}

function ClaudeOptions({ settings, edit }: { settings: AppSettings; edit: SettingsEdit }) {
  const { ai } = settings;
  const claudeModels = useClaudeModels().data;
  const supportsFast = claudeSupportsFast(ai.claudeModel);
  return (
    <>
      <Field
        label="Model"
        description="Claude Code model aliases; availability depends on your account."
      >
        <SettingSelect
          label="Claude model"
          value={ai.claudeModel}
          options={modelChoices("claude", ai, { claude: claudeModels })}
          onChange={(value) => edit((draft) => applyModelChoice(draft.ai, "claude", value, {}))}
        />
      </Field>
      <EffortField
        provider="claude"
        label="Claude thinking effort"
        options={effortOptions("claude", ai.claudeModel)}
        value={ai.claudeEffort === "default" ? "" : ai.claudeEffort}
        onChange={(level) =>
          edit((draft) => {
            draft.ai.claudeEffort = (level || "default") as ClaudeEffort;
          })
        }
      />
      <Field
        label="Fast mode"
        description={
          supportsFast
            ? "Faster Opus output. Uses paid usage credits outside subscription limits."
            : "Choose Opus to use Fast mode."
        }
        disabled={!supportsFast}
      >
        <Switch
          checked={supportsFast && ai.claudeFast}
          disabled={!supportsFast}
          onCheckedChange={(checked) =>
            edit((draft) => {
              draft.ai.claudeFast = checked;
            })
          }
          aria-label="Claude fast mode"
        />
      </Field>
    </>
  );
}

function CodexOptions({ settings, edit }: { settings: AppSettings; edit: SettingsEdit }) {
  const { ai } = settings;
  const status = useProviderStatus("codex");
  const queryClient = useQueryClient();
  const catalog = useCodexModels(providerReady("codex", status.data));
  const refresh = useMutation({
    mutationFn: () => invoke<CodexModelInfo[]>("ai:codexModels", { refresh: true }),
    onSuccess: (models) => queryClient.setQueryData(codexModelsKey, models),
    onError: (error) => toast.error(errorMessage(error)),
  });

  if (!providerReady("codex", status.data)) return null;
  if (catalog.isPending) {
    return (
      <Field label="Model">
        <Status variant="loading">Loading models from Codex…</Status>
      </Field>
    );
  }
  if (catalog.isError) {
    return (
      <Field label="Model" description={errorMessage(catalog.error)}>
        <Button size="small" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          Retry
        </Button>
      </Field>
    );
  }

  const models = catalog.data;
  // Codex default runs the first listed model, so its levels and speeds apply.
  const selected = codexModel(ai, models);
  const tiers = selected?.tiers ?? [];

  const setTier = (tier: string) =>
    edit((draft) => {
      draft.ai.codexServiceTier = tier;
    });

  return (
    <>
      <Field
        label="Model"
        description={`${models.length} models reported by Codex. Availability depends on your account.`}
      >
        <SettingSelect
          label="ChatGPT model"
          value={ai.codexModel}
          options={modelChoices("codex", ai, { codex: models })}
          onChange={(value) =>
            edit((draft) => applyModelChoice(draft.ai, "codex", value, { codex: models }))
          }
        />
      </Field>
      <Field>
        <Button size="small" onClick={() => refresh.mutate()} disabled={refresh.isPending}>
          {refresh.isPending ? "Refreshing…" : "Refresh models"}
        </Button>
      </Field>
      <EffortField
        provider="codex"
        label="ChatGPT reasoning effort"
        options={effortOptions("codex", selected?.slug ?? "", models)}
        descriptions={Object.fromEntries(
          (selected?.efforts ?? []).map((level) => [level.effort, level.description]),
        )}
        value={ai.codexEffort}
        onChange={(level) =>
          edit((draft) => {
            draft.ai.codexEffort = level;
          })
        }
      />
      {tiers.length === 0 ? (
        <Field label="Fast mode" description="Not available for this model." disabled>
          <Switch checked={false} disabled aria-label="Fast mode" />
        </Field>
      ) : tiers.length === 1 ? (
        <Field
          label={`${tiers[0].name} mode`}
          description={tiers[0].description || "Faster output uses more of your plan's usage."}
        >
          <Switch
            checked={ai.codexServiceTier === tiers[0].id}
            onCheckedChange={(checked) => setTier(checked ? tiers[0].id : "")}
            aria-label={`${tiers[0].name} mode`}
          />
        </Field>
      ) : (
        <Field label="Speed" description="Faster tiers use more of your plan's usage.">
          <SettingSelect
            label="ChatGPT speed"
            value={ai.codexServiceTier}
            options={[
              {
                value: "",
                label: "Standard",
                sublabel: "Normal speed and usage",
              },
              ...tiers.map((tier) => ({
                value: tier.id,
                label: tier.name,
                sublabel: tier.description,
              })),
            ]}
            onChange={setTier}
          />
        </Field>
      )}
    </>
  );
}

/** Effort for providers whose model field lives in provider-accounts: the API routes, Gemini, Grok. */
function OtherEffort({
  provider,
  settings,
  edit,
}: {
  provider: AIProvider;
  settings: AppSettings;
  edit: SettingsEdit;
}) {
  const apiProvider = isApiKeyProvider(provider) ? provider : null;
  const configured = useApiKeyStatuses().data?.[apiProvider ?? "openai"].configured ?? false;
  const api = useApiModels(apiProvider ?? "openai", Boolean(apiProvider) && configured);
  const options = savedModelEffort(settings.ai, provider, { api: api.data });
  return (
    <EffortField
      provider={provider}
      label={`${PROVIDER_LABEL[provider]} effort`}
      options={options}
      value={isApiKeyProvider(provider) ? (settings.ai.apiEffort[provider] ?? "") : ""}
      onChange={(level) =>
        edit((draft) => {
          if (!isApiKeyProvider(provider)) return;
          const efforts = { ...draft.ai.apiEffort };
          if (level) efforts[provider] = level;
          else delete efforts[provider];
          draft.ai.apiEffort = efforts;
        })
      }
    />
  );
}

function CodexSetupField({ defaultProvider }: { defaultProvider: AIProvider }) {
  const [open, setOpen] = useState(false);
  return (
    <FieldSet title="ChatGPT via Codex" id="settings-search-codex-setup" tabIndex={-1}>
      {open || defaultProvider === "codex" ? (
        <Field description={<SubscriptionDetail provider="codex" />}>
          <CliAccountControls provider="codex" />
        </Field>
      ) : (
        <Button size="small" onClick={() => setOpen(true)}>
          Set up ChatGPT via Codex
        </Button>
      )}
    </FieldSet>
  );
}

export function AITab() {
  const { settings, edit } = useSettingsEditor();
  const [changingProvider, setChangingProvider] = useState(false);
  if (!settings) return <Status variant="loading">Loading settings…</Status>;
  const { ai } = settings;
  const chatgptPreview = chatGPTPreviewAvailable();
  const showAIOptions = ai.enabled || !ai.providerChosen;
  const showProviderPicker = showAIOptions || changingProvider;

  return (
    <>
      <FieldSet title="AI Features" id="settings-search-ai-features" tabIndex={-1}>
        <EnableAIField ai={ai} edit={edit} />
      </FieldSet>

      {chatgptPreview ? <ChatGPTAccountSettings settings={settings} edit={edit} /> : null}

      {!ai.providerChosen ? (
        <Text color="secondary">Choose an AI provider below to finish setup.</Text>
      ) : null}

      {!isAppStoreBuild && !showProviderPicker ? (
        <>
          <CodexSetupField defaultProvider={ai.provider} />
          <Button
            size="small"
            data-settings-search-reveal="provider"
            onClick={() => setChangingProvider(true)}
          >
            Change default provider
          </Button>
        </>
      ) : null}

      {showProviderPicker ? (
        <>
          <FieldSet
            title="Default provider"
            id="settings-search-provider"
            tabIndex={-1}
            description="Powers briefings, triage, and other AI features, and the Assistant unless you pick another model in its composer."
          >
            <Field orientation="vertical">
              <RadioGroup
                value={ai.providerChosen ? ai.provider : ""}
                onValueChange={(value) =>
                  edit((draft) => {
                    draft.ai.provider = value as AIProvider;
                    draft.ai.providerChosen = true;
                  })
                }
              >
                {PROVIDER_GROUPS.filter(
                  (group) => chatgptPreview || !group.providers.includes("chatgpt"),
                ).map((group) => (
                  <div
                    key={group.title}
                    role="group"
                    aria-label={group.title}
                    className="flex flex-col gap-2"
                  >
                    <span className="flex flex-col pt-1">
                      <Text variant="small-strong" color="secondary">
                        {group.title}
                      </Text>
                      {group.description ? (
                        <Text variant="small" color="tertiary">
                          {group.description}
                        </Text>
                      ) : null}
                    </span>
                    {group.providers.map((provider) => (
                      <div key={provider} className="flex items-start justify-between gap-3">
                        <Label className="min-w-0 items-start">
                          <RadioGroupItem value={provider} className="mt-0.5" />
                          <span className="flex min-w-0 flex-col">
                            <span className="flex items-center gap-1.5">
                              <ProviderMark provider={provider} className="size-3.5" />
                              <Text>{providerSetupLabel(provider)}</Text>
                            </span>
                            {isSubscriptionProvider(provider) ? (
                              <SubscriptionDetail provider={provider} />
                            ) : (
                              <Text variant="small" color="tertiary">
                                {PROVIDER_DETAIL[provider]}
                              </Text>
                            )}
                          </span>
                        </Label>
                        {isSubscriptionProvider(provider) ? (
                          <CliAccountControls provider={provider} />
                        ) : null}
                      </div>
                    ))}
                  </div>
                ))}
              </RadioGroup>
            </Field>
            {ai.providerChosen && !mayShareGoogleData(ai.provider) ? (
              <Callout color="secondary">{GOOGLE_DATA_WITHHELD_NOTICE}</Callout>
            ) : null}
            {ai.providerChosen && ai.provider === "claude" ? (
              <ClaudeOptions settings={settings} edit={edit} />
            ) : null}
            {ai.providerChosen && ai.provider === "codex" ? (
              <CodexOptions settings={settings} edit={edit} />
            ) : null}
            {ai.providerChosen && ai.provider === "gemini" ? (
              <GeminiModelField settings={settings} edit={edit} />
            ) : null}
            {ai.providerChosen && isApiKeyProvider(ai.provider) ? (
              <ApiModelField provider={ai.provider} settings={settings} edit={edit} />
            ) : null}
            {ai.providerChosen && ai.provider !== "claude" && ai.provider !== "codex" ? (
              <OtherEffort provider={ai.provider} settings={settings} edit={edit} />
            ) : null}
          </FieldSet>

          <ApiKeysSection />
        </>
      ) : null}

      {showAIOptions ? (
        <>
          <FieldSet title="Language" id="settings-search-language" tabIndex={-1}>
            <Field
              label="Reply language"
              description="Briefings, summaries, suggested tasks, reply drafts, Quick Capture and the Assistant write in this language, whatever language your email is in."
            >
              <SettingSelect
                label="Reply language"
                value={ai.replyLanguage}
                options={[
                  { value: "", label: "Automatic" },
                  ...AI_LANGUAGES.map(({ id, label }) => ({ value: id, label })),
                ]}
                onChange={(value) =>
                  edit((draft) => {
                    draft.ai.replyLanguage = value as AILanguage;
                  })
                }
              />
            </Field>
          </FieldSet>

          <FieldSet
            title="Features"
            id="settings-search-ai-feature-list"
            tabIndex={-1}
            description="Turn individual AI features on or off."
          >
            {FEATURES.map(({ feature, label, description }) => {
              const disabled = feature === "autoBriefing" && !ai.features.briefing;
              return (
                <Field
                  key={feature}
                  label={label}
                  description={disabled ? "Turn on Daily briefing first." : description}
                  disabled={disabled}
                >
                  <Switch
                    checked={ai.features[feature]}
                    disabled={disabled}
                    onCheckedChange={(checked) =>
                      edit((draft) => {
                        draft.ai.features[feature] = checked;
                      })
                    }
                    aria-label={label}
                  />
                </Field>
              );
            })}
          </FieldSet>

          <MemorySettings />
          <UsageSettings />
        </>
      ) : null}
    </>
  );
}
