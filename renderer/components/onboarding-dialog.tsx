import * as React from "react";
import { RadioGroup as RadioGroupPrimitive } from "radix-ui";
import { CalendarDays, Mail, Sparkles } from "lucide-react";
import {
  Button,
  Callout,
  DialogContent,
  DialogTitle,
  Dialog,
  Input,
  KeyCaps,
  Status,
  Switch,
  Text,
} from "@renderer/ui";
import { cn } from "@renderer/ui/utils";
import type { AIProvider, ApiProviderId, CliProviderId, SourceId } from "@main/shared-types";

import appIcon from "../../app-icon.png";
import { acceleratorKeys } from "@shared/accelerator";
import { FEEDBACK_EMAIL } from "@shared/feedback";
import { isRendererDemoMode } from "../lib/demo";
import { sendFeedback } from "../lib/feedback";
import { nothingConnected } from "../lib/home";
import { useLicenseStatus } from "../lib/license";
import {
  aiPlanCopy,
  ONBOARDING_STEPS,
  providerIndicator,
  providerReady,
  type OnboardingStep,
} from "../lib/onboarding";
import { useAccounts } from "../lib/queries";
import {
  API_KEY_PROVIDERS,
  isApiKeyProvider,
  PROVIDER_DETAIL,
  PROVIDER_LABEL,
  providerSetupLabel,
  SUBSCRIPTION_PROVIDERS,
  useSettingsEditor,
} from "../lib/settings";
import { shortcutKeys, SHORTCUTS } from "../lib/shortcuts";
import { useStartAtLogin } from "../lib/use-start-at-login";
import { API_KEY_HELP, useApiKeyMutations, useApiKeyStatuses } from "../settings/provider-accounts";
import { SettingSelect } from "../settings/setting-select";
import { AIConsentDialog } from "./ai-consent-dialog";
import { GmailConnect } from "./gmail-connect";
import { MailAccountConnect } from "./mail-account-connect";
import { GoogleConnect } from "./google-sign-in";
import { CliAccountControls, useProviderStatus } from "./cli-account";
import { ProviderMark } from "./provider-logo";
import {
  CalendarAccessButton,
  calendarAccessHint,
  RemindersAccessButton,
  remindersAccessHint,
} from "./source-access";
import { showMenuBarPanel } from "./setup-checklist";
import { SourceIcon } from "./source-dot";
import { AppleRemindersLogo, GmailLogo, GoogleCalendarLogo, GoogleTasksLogo } from "./source-logos";
import "./onboarding.css";

type Direction = "forward" | "back" | "none";

/**
 * The first-run welcome: what DayBoard is, connecting Google and Reminders, choosing an AI
 * provider and the shortcuts worth knowing. Every step is optional; closing it at any point
 * counts as done (Help → Welcome to DayBoard… shows it again). Mount it to show it, so each
 * showing starts at the first step.
 *
 * Beside the steps, an example day fills in with each source as it's connected, so the person
 * sees what each step adds.
 */
export function OnboardingDialog({ onDone }: { onDone: () => void }) {
  const { settings, edit } = useSettingsEditor();
  const [step, setStep] = React.useState<OnboardingStep>("welcome");
  const [direction, setDirection] = React.useState<Direction>("none");
  const [choice, setChoice] = React.useState<AIProvider | "">("");
  const [confirmingAi, setConfirmingAi] = React.useState(false);
  const index = ONBOARDING_STEPS.indexOf(step);
  const current = settings?.ai.enabled && settings.ai.providerChosen ? settings.ai.provider : "";
  // A background AI feature can start the trial, so wait until the choice can answer: the
  // selected tool installed and signed in, or a key saved for the selected API.
  const provider = isSubscriptionProvider(choice) ? choice : undefined;
  const status = useProviderStatus(provider);
  const apiKeys = useApiKeyStatuses().data;
  const ready =
    choice !== "" && isApiKeyProvider(choice)
      ? apiKeys?.[choice].configured === true
      : !status.isFetching && providerReady(provider, status.data);

  function goTo(target: OnboardingStep) {
    // The AI step starts on the provider already in use, if any. A build with no command-line
    // tools has only API keys to offer, so it starts on the first of those.
    if (target === "ai") {
      setChoice(current || (SUBSCRIPTION_PROVIDERS.length > 0 ? "" : API_KEY_PROVIDERS[0]));
    }
    setDirection(ONBOARDING_STEPS.indexOf(target) < index ? "back" : "forward");
    setStep(target);
  }
  const next = () => goTo(ONBOARDING_STEPS[index + 1] ?? "done");
  const back = () => goTo(ONBOARDING_STEPS[index - 1] ?? "welcome");

  function turnOnAi() {
    if (!choice || !ready) return;
    edit((draft) => {
      draft.ai.provider = choice;
      draft.ai.providerChosen = true;
      draft.ai.enabled = true;
    });
    next();
  }

  return (
    <Dialog open onOpenChange={(value) => (value ? undefined : onDone())}>
      <DialogContent
        aria-describedby={undefined}
        onPointerDownOutside={(event) => event.preventDefault()}
        // Focus the dialog itself, not "Skip setup", so nothing shows a focus ring on launch;
        // Tab still reaches every button.
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
        className={cn(
          "onboarding grid h-[min(86vh,34rem)] w-[min(92vw,52rem)] max-h-none overflow-hidden outline-none",
          "grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]",
        )}
      >
        <div className="flex min-h-0 flex-col">
          <StepProgress index={index} />
          <div className="relative min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-7 pt-5 pb-4">
            <div
              key={step}
              className="onboarding-step flex min-h-full flex-col"
              data-direction={direction}
            >
              {step === "welcome" ? <WelcomeStep /> : null}
              {step === "connect" ? <ConnectStep /> : null}
              {step === "ai" ? <AiStep choice={choice} onChoice={setChoice} /> : null}
              {step === "done" ? <DoneStep /> : null}
            </div>
          </div>
          <div className="flex items-center gap-2 border-t border-separator px-5 py-3">
            {step === "done" ? null : (
              <Button variant="transparent" onClick={onDone}>
                Skip setup
              </Button>
            )}
            <div className="ml-auto flex items-center gap-2">
              {index > 0 ? <Button onClick={back}>Back</Button> : null}
              {step === "welcome" || step === "connect" ? (
                <Button variant="accent" onClick={next}>
                  {step === "welcome" ? "Get started" : "Continue"}
                </Button>
              ) : step === "ai" && choice && choice !== current ? (
                <>
                  <Button onClick={next}>Not now</Button>
                  <Button variant="accent" onClick={() => setConfirmingAi(true)} disabled={!ready}>
                    Turn on AI
                  </Button>
                </>
              ) : step === "ai" ? (
                <Button variant="accent" onClick={next}>
                  Continue
                </Button>
              ) : (
                <Button variant="accent" onClick={onDone}>
                  Start using DayBoard
                </Button>
              )}
            </div>
          </div>
        </div>
        <DayPreview step={step} assistant={choice || current} />
        {choice ? (
          <AIConsentDialog
            open={confirmingAi}
            onOpenChange={setConfirmingAi}
            provider={choice}
            onConfirm={turnOnAi}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function StepProgress({ index }: { index: number }) {
  return (
    <div className="px-7 pt-6">
      <span className="sr-only">
        Step {index + 1} of {ONBOARDING_STEPS.length}
      </span>
      <div className="flex gap-1.5" aria-hidden="true">
        {ONBOARDING_STEPS.map((item, position) => (
          <span
            key={item}
            className={cn(
              "h-1 flex-1 rounded-full transition-colors duration-[250ms]",
              position <= index ? "bg-accent" : "bg-control",
            )}
          />
        ))}
      </div>
    </div>
  );
}

function StepHeading({ title, children }: { title: string; children?: React.ReactNode }) {
  return (
    <div className="mb-5 flex flex-col gap-1.5">
      <DialogTitle className="text-heading1">{title}</DialogTitle>
      {children ? (
        <Text as="p" color="secondary">
          {children}
        </Text>
      ) : null}
    </div>
  );
}

function WelcomeStep() {
  return (
    <div className="onboarding-texts my-auto flex flex-col items-start gap-3 pb-4">
      <img src={appIcon} alt="" className="-ml-1.5 size-16" draggable={false} />
      <DialogTitle className="text-heading1">Welcome to DayBoard</DialogTitle>
      <Text as="p" variant="large" color="secondary" className="max-w-[34ch]">
        Your Google Tasks, Apple Reminders, Gmail and Google Calendar, together on one agenda.
      </Text>
      <Text as="p" color="tertiary" className="mt-3 max-w-[44ch]">
        There’s no DayBoard account to create. Your calendar, tasks, reminders and mail go straight
        from Google and Apple to this Mac, and every step here is optional.
      </Text>
    </div>
  );
}

/** The 28px icon tile that marks an account or provider in a row. */
function IconTile({ children }: { children: React.ReactNode }) {
  return (
    <span className="flex size-9 shrink-0 items-center justify-center gap-0.5 rounded-lg border border-separator bg-background">
      {children}
    </span>
  );
}

function AccountRow({
  icon,
  title,
  description,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  /** Left out once the row is done and its status says it all, so five rows still fit. */
  description?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-center gap-3 rounded-xl bg-well px-3.5 py-2.5">
      <IconTile>{icon}</IconTile>
      <div className="flex min-w-0 flex-1 flex-col">
        <Text variant="strong">{title}</Text>
        {description ? (
          <Text variant="small" color="secondary">
            {description}
          </Text>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center">{children}</div>
    </div>
  );
}

function SuccessCheck({ className }: { className?: string }) {
  return (
    <span className={cn("onboarding-check", className)} aria-hidden="true">
      <svg viewBox="0 0 24 24" fill="none" className="size-full">
        <circle cx="12" cy="12" r="10" fill="currentColor" opacity="0.16" />
        <path
          d="M7.5 12.4l3 3 6-6.3"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function Connected({ children }: { children: React.ReactNode }) {
  return (
    <span className="inline-flex items-center gap-1.5 text-small font-medium text-support-green">
      <SuccessCheck className="size-4" />
      {children}
    </span>
  );
}

function ConnectStep() {
  const accountsQuery = useAccounts();
  const accounts = accountsQuery.data;
  // A failed check shouldn't read as "Checking…" forever; Settings → Sources can retry.
  const checking = accountsQuery.isError ? (
    <Status variant="neutral">Couldn’t check</Status>
  ) : (
    <Status variant="loading">Checking…</Status>
  );
  const google = accounts?.google;
  const reminders = accounts?.reminders;
  const macCalendar = accounts?.calendar;

  return (
    <>
      <StepHeading title="Connect your accounts">
        Start with the two that take one click. All are optional; change them later in Settings →
        Sources.
      </StepHeading>
      <div className="flex flex-col gap-1.5">
        {/* The sources macOS grants from a single prompt come first, so a first item shows up
            before anyone is sent to a browser or asked for an app password. */}
        <AccountRow
          icon={<AppleRemindersLogo className="size-4 text-support-orange" />}
          title="Apple Reminders"
          description={
            reminders === "full-access"
              ? undefined
              : remindersAccessHint(reminders ?? "not-determined")
          }
        >
          {reminders === undefined ? (
            checking
          ) : reminders === "full-access" ? (
            <Connected>Allowed</Connected>
          ) : (
            <RemindersAccessButton access={reminders} />
          )}
        </AccountRow>
        <AccountRow
          icon={<CalendarDays className="size-4 text-support-red" />}
          title="iCloud Calendars"
          description={
            macCalendar === "full-access"
              ? undefined
              : calendarAccessHint(macCalendar ?? "not-determined")
          }
        >
          {macCalendar === undefined ? (
            checking
          ) : macCalendar === "full-access" ? (
            <Connected>Allowed</Connected>
          ) : (
            <CalendarAccessButton access={macCalendar} />
          )}
        </AccountRow>
        <AccountRow
          icon={
            <>
              <GoogleTasksLogo className="size-3 text-support-blue" />
              <GoogleCalendarLogo className="size-3 text-support-green" />
            </>
          }
          title="Google"
          description={
            google?.connected
              ? (google.email ?? "Signed in")
              : google && !google.hasCredentials
                ? "Google sign-in isn’t available in this build."
                : "Tasks and Calendar. You finish signing in in your browser."
          }
        >
          {!google ? (
            checking
          ) : google.connected ? (
            <Connected>Connected</Connected>
          ) : google.hasCredentials ? (
            <GoogleConnect />
          ) : (
            <Status variant="neutral">Unavailable</Status>
          )}
        </AccountRow>
        {accounts?.otherMail?.email ? (
          <AccountRow
            icon={<Mail className="size-4 text-support-red" />}
            title="Email"
            description={accounts.otherMail.email}
          >
            {accounts.otherMail.connected ? (
              <Connected>Connected</Connected>
            ) : (
              <MailAccountConnect label="Enter a New Password" />
            )}
          </AccountRow>
        ) : google?.connected ? (
          <AccountRow
            icon={<GmailLogo className="size-4 text-support-red" />}
            title="Gmail"
            description={
              accounts?.gmail.connected
                ? (accounts.gmail.email ?? "Connected")
                : "Needs a Google app password."
            }
          >
            {accounts?.gmail.connected ? <Connected>Connected</Connected> : <GmailConnect />}
          </AccountRow>
        ) : null}
        {/* Offered as soon as there is a day to come back to, not only on the last step. */}
        {accounts && !nothingConnected(accounts) && !isRendererDemoMode() ? (
          <div className="flex items-center justify-between gap-4 px-3.5 pt-1.5">
            <div className="flex min-w-0 flex-col">
              <Text id="onboarding-connect-login-label" variant="strong">
                Open DayBoard when you log in
              </Text>
              <Text variant="small" color="secondary">
                So your day is ready each morning.
              </Text>
            </div>
            <OpenAtLoginSwitch labelledBy="onboarding-connect-login-label" />
          </div>
        ) : null}
      </div>
    </>
  );
}

/** The macOS login item. Off until the person turns it on; nothing here registers it for them. */
function OpenAtLoginSwitch({ labelledBy }: { labelledBy: string }) {
  const login = useStartAtLogin();
  return (
    <Switch
      aria-labelledby={labelledBy}
      checked={login.data?.openAtLogin ?? false}
      disabled={!login.data || login.setOpenAtLogin.isPending}
      onCheckedChange={(checked) => login.setOpenAtLogin.mutate(checked)}
    />
  );
}

function isSubscriptionProvider(provider: AIProvider | ""): provider is CliProviderId {
  return (SUBSCRIPTION_PROVIDERS as readonly string[]).includes(provider);
}

function AiStep({
  choice,
  onChoice,
}: {
  choice: AIProvider | "";
  onChoice: (provider: AIProvider) => void;
}) {
  const plan = aiPlanCopy(useLicenseStatus().data?.status);
  const selected = isSubscriptionProvider(choice) ? choice : undefined;
  const selectedStatus = useProviderStatus(selected).data;
  const subscriptions = SUBSCRIPTION_PROVIDERS.length > 0;
  const apiProvider = choice !== "" && isApiKeyProvider(choice) ? choice : undefined;
  const apiKeys = useApiKeyStatuses().data;

  return (
    <>
      <StepHeading title="Set up AI (optional)">
        {subscriptions
          ? "DayBoard’s AI runs on a subscription you already have, through its command-line tool on this Mac, or on your own API key."
          : "Choose an AI provider and paste its API key."}
      </StepHeading>
      {subscriptions ? (
        <RadioGroupPrimitive.Root
          aria-label="AI provider"
          value={choice}
          onValueChange={(value) => onChoice(value as AIProvider)}
          className="grid grid-cols-2 gap-2"
        >
          {SUBSCRIPTION_PROVIDERS.map((provider) => (
            <ProviderChoice key={provider} provider={provider} />
          ))}
        </RadioGroupPrimitive.Root>
      ) : null}
      {apiProvider || !subscriptions ? (
        <ApiKeySetup provider={apiProvider ?? API_KEY_PROVIDERS[0]} onChoice={onChoice} />
      ) : (
        <div className="mt-2 flex min-h-8 flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <Text variant="small" color="secondary" className="min-w-0">
            {selected
              ? selectedStatus && !selectedStatus.ok && selectedStatus.reason !== "not-logged-in"
                ? selectedStatus.message
                : PROVIDER_DETAIL[selected]
              : null}
          </Text>
          <div className="flex flex-wrap items-center gap-1">
            {selected ? <CliAccountControls provider={selected} hideStatus /> : null}
            <Button
              size="small"
              variant="transparent"
              className="-mr-2.5 shrink-0"
              // Start on a provider whose key is already saved, if there is one.
              onClick={() =>
                onChoice(
                  API_KEY_PROVIDERS.find((provider) => apiKeys?.[provider].configured) ??
                    API_KEY_PROVIDERS[0],
                )
              }
            >
              Use an API key instead…
            </Button>
          </div>
        </div>
      )}
      {plan ? (
        <Callout color="secondary" icon={<Sparkles />} className="mt-2">
          {plan}
        </Callout>
      ) : null}
    </>
  );
}

/**
 * An API key, pasted right here: someone without one of the command-line tools installed can
 * still turn AI on without leaving the welcome for Settings.
 */
function ApiKeySetup({
  provider,
  onChoice,
}: {
  provider: ApiProviderId;
  onChoice: (provider: AIProvider) => void;
}) {
  const status = useApiKeyStatuses().data?.[provider];
  const { save } = useApiKeyMutations(provider);
  const [draft, setDraft] = React.useState("");
  const saveKey = () =>
    save.mutate(draft, {
      onSuccess: () => {
        setDraft("");
        onChoice(provider);
      },
    });

  return (
    <div className="mt-2 flex flex-col gap-1.5">
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim() && !save.isPending) saveKey();
        }}
      >
        <SettingSelect
          label="API key provider"
          value={provider}
          options={API_KEY_PROVIDERS.map((id) => ({ value: id, label: PROVIDER_LABEL[id] }))}
          onChange={(value) => {
            setDraft("");
            onChoice(value as ApiProviderId);
          }}
        />
        <Input
          type="password"
          aria-label={`${PROVIDER_LABEL[provider]} key`}
          placeholder={status?.configured ? "Enter a new key to replace it" : "Paste your API key"}
          value={draft}
          autoComplete="off"
          onChange={(event) => setDraft(event.target.value)}
          className="min-w-0 flex-1"
        />
        <Button type="submit" size="small" disabled={!draft.trim() || save.isPending}>
          Save Key
        </Button>
      </form>
      <Text variant="small" color="secondary">
        {status?.configured
          ? `Saved key ending in ${status.hint}. Turn on AI to start using it.`
          : API_KEY_HELP[provider]}
      </Text>
    </div>
  );
}

function ProviderChoice({ provider }: { provider: CliProviderId }) {
  const status = useProviderStatus(provider).data;
  const indicator = providerIndicator(status);
  return (
    <RadioGroupPrimitive.Item
      value={provider}
      className={cn(
        "flex min-w-0 items-center gap-1.5 rounded-xl border border-separator bg-background px-2 py-2.5 text-left",
        "transition-[border-color,background-color,box-shadow] duration-150",
        "hover:bg-list-hover",
        "data-[state=checked]:border-accent data-[state=checked]:bg-accent-5 data-[state=checked]:shadow-[inset_0_0_0_1px_var(--color-accent)]",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent",
      )}
    >
      <IconTile>
        <ProviderMark provider={provider} className="size-4" />
      </IconTile>
      <span className="flex min-w-0 flex-col gap-0.5">
        <Text variant="strong">{providerSetupLabel(provider)}</Text>
        <Status variant={indicator.variant}>{indicator.text}</Status>
      </span>
    </RadioGroupPrimitive.Item>
  );
}

function DoneStep() {
  const { settings } = useSettingsEditor();
  const quickCapture = settings?.system.quickCapture;
  const demo = isRendererDemoMode();

  return (
    <>
      <StepHeading title="You’re all set">
        A few shortcuts make DayBoard faster. Press ? any time to see them all.
      </StepHeading>
      <ul className="flex flex-col rounded-xl bg-well px-3.5 py-1">
        {quickCapture?.enabled ? (
          <ShortcutRow
            title="Quick Capture from any app"
            keys={acceleratorKeys(quickCapture.hotkey)}
          />
        ) : null}
        <ShortcutRow title="Search and jump anywhere" keys={shortcutKeys(SHORTCUTS.commandMenu)} />
        <ShortcutRow title="All keyboard shortcuts" keys={["?"]} />
        {demo ? null : (
          <li className="flex items-center justify-between gap-3 py-2.5">
            <Text id="onboarding-login-label">Open DayBoard when you log in</Text>
            <OpenAtLoginSwitch labelledBy="onboarding-login-label" />
          </li>
        )}
      </ul>
      {settings?.system.menuBar.enabled ? (
        <div className="mt-2.5 flex items-center justify-between gap-4">
          <Text as="p" variant="small" color="secondary">
            DayBoard is in the menu bar, too: click its icon for today’s agenda.
          </Text>
          <Button size="small" className="shrink-0" onClick={showMenuBarPanel}>
            Show Me
          </Button>
        </div>
      ) : null}
      <div className="mt-4 flex items-center justify-between gap-4">
        <Text as="p" variant="small" color="secondary">
          Questions, bugs or ideas? Send Feedback starts an email to {FEEDBACK_EMAIL} with your
          DayBoard and macOS versions filled in. It’s also in the Help menu.
        </Text>
        <Button size="small" className="shrink-0" onClick={() => void sendFeedback()}>
          Send Feedback…
        </Button>
      </div>
    </>
  );
}

function ShortcutRow({ title, keys }: { title: string; keys: string[] }) {
  return (
    <li className="flex items-center justify-between gap-3 border-b border-separator py-2.5">
      <Text>{title}</Text>
      <KeyCaps keys={keys} />
    </li>
  );
}

interface ExampleItem {
  source: SourceId;
  title: string;
  meta: string;
  account: "calendar" | "google" | "gmail" | "reminders";
}

/** Fictional items: the welcome shows what a day looks like before anything is connected. */
const EXAMPLE_DAY: ExampleItem[] = [
  { source: "calendar", title: "Design review", meta: "9:30 AM", account: "calendar" },
  {
    source: "mail",
    title: "Contract redlines from Jordan",
    meta: "Waiting on you",
    account: "gmail",
  },
  { source: "tasks", title: "Send the Q4 plan", meta: "Due today", account: "google" },
  { source: "reminders", title: "Pick up dry cleaning", meta: "6:00 PM", account: "reminders" },
];

/**
 * An example day beside the steps. On the welcome it's all there; from the accounts step on, a
 * source fills in once it's connected, so skipping one shows what's missing.
 */
function DayPreview({ step, assistant }: { step: OnboardingStep; assistant: AIProvider | "" }) {
  const accounts = useAccounts().data;
  const today = React.useMemo(
    () =>
      new Intl.DateTimeFormat(undefined, {
        weekday: "long",
        month: "long",
        day: "numeric",
      }).format(new Date()),
    [],
  );
  const connected = {
    // Events come from Google Calendar or from the calendars on this Mac.
    calendar: Boolean(accounts?.google.connected) || accounts?.calendar === "full-access",
    google: Boolean(accounts?.google.connected),
    gmail: Boolean(accounts?.gmail.connected || accounts?.otherMail?.connected),
    reminders: accounts?.reminders === "full-access",
  };
  const showAll = step === "welcome";
  const showAssistant = step === "ai" || step === "done";

  return (
    <aside
      aria-label="Example day"
      className="flex min-h-0 flex-col justify-center gap-3 border-l border-separator bg-background-secondary px-6 py-6"
    >
      <Text variant="small" color="tertiary">
        {showAll ? "An example day" : "Your day, as you set it up"}
      </Text>
      <div className="rounded-xl border border-separator bg-background p-3 shadow-[0_1px_2px_rgb(0_0_0/0.06)]">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <div className="flex flex-col">
            <Text variant="strong">Today</Text>
            <Text variant="small" color="tertiary">
              {today}
            </Text>
          </div>
          {step === "done" ? <SuccessCheck className="size-5 text-support-green" /> : null}
        </div>
        <ul className="flex flex-col">
          {EXAMPLE_DAY.map((item, order) =>
            showAll || connected[item.account] ? (
              <li
                key={`${item.source}-shown`}
                className="onboarding-row flex items-center gap-2.5 rounded-lg px-1 py-2"
                style={{ "--onboarding-order": order } as React.CSSProperties}
              >
                <SourceIcon source={item.source} />
                <Text className="min-w-0 flex-1" truncate>
                  {item.title}
                </Text>
                <Text variant="small" color="tertiary" className="shrink-0">
                  {item.meta}
                </Text>
              </li>
            ) : (
              <li
                key={`${item.source}-missing`}
                className="onboarding-row my-0.5 flex items-center gap-2.5 rounded-lg border border-dashed border-separator px-2 py-1.5"
              >
                <SourceIcon source={item.source} className="opacity-50" />
                <span className="h-1.5 flex-1 rounded-full bg-control" aria-hidden="true" />
                <Text variant="small" color="tertiary" className="shrink-0">
                  {item.account === "calendar"
                    ? "Add a calendar"
                    : item.account === "google"
                      ? "Connect Google"
                      : item.account === "gmail"
                        ? "Connect Gmail"
                        : "Allow Reminders"}
                </Text>
              </li>
            ),
          )}
        </ul>
      </div>
      {/* Held open on every step so the day stays put when the Assistant appears. */}
      <div className="min-h-[6.5rem]">
        {showAssistant ? <AssistantNote provider={assistant} /> : null}
      </div>
    </aside>
  );
}

function AssistantNote({ provider }: { provider: AIProvider | "" }) {
  if (!provider)
    return (
      <div className="onboarding-row flex items-center gap-2.5 rounded-xl border border-dashed border-separator px-3 py-2.5">
        <Sparkles className="size-4 shrink-0 text-tertiary" aria-hidden="true" />
        <Text variant="small" color="tertiary">
          With AI on, the Assistant sums up your day and drafts replies.
        </Text>
      </div>
    );
  return (
    <div
      key={provider}
      className="onboarding-row flex flex-col gap-1.5 rounded-xl border border-separator bg-background px-3 py-2.5 shadow-[0_1px_2px_rgb(0_0_0/0.06)]"
    >
      <span className="flex items-center gap-1.5">
        <ProviderMark provider={provider} className="size-3.5" />
        <Text variant="small" color="secondary">
          Assistant
        </Text>
      </span>
      <Text>
        Your design review is at 9:30, and Jordan is waiting on the contract redlines. Want a draft
        reply?
      </Text>
    </div>
  );
}
