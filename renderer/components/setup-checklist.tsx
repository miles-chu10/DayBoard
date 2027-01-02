import * as React from "react";
import { CalendarDays, CircleCheck, Mail, Power, Sparkles } from "lucide-react";
import { Button, Text, toast } from "@renderer/ui";
import { cn } from "@renderer/ui/utils";
import type { AccountsStatus } from "@main/shared-types";

import { isRendererDemoMode } from "../lib/demo";
import { nothingConnected } from "../lib/home";
import { errorMessage, invoke, openSettings } from "../lib/ipc";
import { useAccounts } from "../lib/queries";
import { useSettingsEditor } from "../lib/settings";
import {
  setupChecklistShown,
  setupComplete,
  setupProgress,
  setupSteps,
  type SetupStepId,
} from "../lib/setup-checklist";
import { useStartAtLogin } from "../lib/use-start-at-login";
import { GmailConnect } from "./gmail-connect";
import { GoogleConnect } from "./google-sign-in";
import {
  CalendarAccessButton,
  calendarAccessHint,
  RemindersAccessButton,
  remindersAccessHint,
} from "./source-access";
import { AppleRemindersLogo, GmailLogo, GoogleCalendarLogo, GoogleTasksLogo } from "./source-logos";

/** Opens today's agenda under the menu bar icon, so a new user sees where it lives. */
export function showMenuBarPanel() {
  invoke("panel:show", { surface: "menubar" }).catch((error) =>
    toast.error(`Couldn’t open the menu bar panel: ${errorMessage(error)}`),
  );
}

/**
 * Home's setup steps for a new install: what is connected, what is one click away, and the two
 * things that bring DayBoard back each day (open at login, the menu bar). It replaces an empty
 * board after a skipped welcome, and stays until every step is done or it's hidden.
 */
export function SetupChecklist() {
  const accounts = useAccounts().data;
  const { settings, edit } = useSettingsEditor();
  const shown = setupChecklistShown({
    accounts,
    enabled: settings?.general.setupChecklist ?? false,
    demo: isRendererDemoMode(),
  });
  if (!shown || !accounts || !settings) return null;
  return (
    <SetupChecklistCard
      accounts={accounts}
      aiEnabled={settings.ai.enabled}
      menuBar={settings.system.menuBar.enabled}
      // An empty board shows the steps whether or not the checklist is still on.
      onFinish={
        settings.general.setupChecklist
          ? () =>
              edit((draft) => {
                draft.general.setupChecklist = false;
              })
          : undefined
      }
    />
  );
}

function SetupChecklistCard({
  accounts,
  aiEnabled,
  menuBar,
  onFinish,
}: {
  accounts: AccountsStatus;
  aiEnabled: boolean;
  menuBar: boolean;
  onFinish: (() => void) | undefined;
}) {
  const login = useStartAtLogin();
  const openAtLogin = login.data?.openAtLogin;
  const steps = setupSteps({ accounts, openAtLogin, aiEnabled });
  const empty = nothingConnected(accounts);
  // Done only once macOS has answered about the login item, so a slow answer can't end it early.
  const complete = !empty && openAtLogin !== undefined && setupComplete(steps);
  const finish = React.useEffectEvent(() => onFinish?.());
  React.useEffect(() => {
    if (complete) finish();
  }, [complete]);
  if (complete) return null;

  const { done, total } = setupProgress(steps);
  const rows: Record<SetupStepId, Omit<StepRowProps, "done">> = {
    reminders: {
      icon: <AppleRemindersLogo className="size-4 text-support-orange" />,
      title: "Apple Reminders",
      detail: remindersAccessHint(accounts.reminders),
      doneDetail: "Allowed",
      action: <RemindersAccessButton access={accounts.reminders} />,
    },
    calendar: {
      icon: <CalendarDays className="size-4 text-support-red" />,
      title: "iCloud Calendars",
      detail: calendarAccessHint(accounts.calendar),
      doneDetail: "Allowed",
      action: <CalendarAccessButton access={accounts.calendar} />,
    },
    google: {
      icon: (
        <>
          <GoogleTasksLogo className="size-3 text-support-blue" />
          <GoogleCalendarLogo className="size-3 text-support-green" />
        </>
      ),
      title: "Google Tasks and Calendar",
      detail: "You finish signing in in your browser.",
      doneDetail: accounts.google.email ?? "Signed in",
      action: <GoogleConnect />,
    },
    gmail: {
      icon: accounts.otherMail?.connected ? (
        <Mail className="size-4 text-support-red" />
      ) : (
        <GmailLogo className="size-4 text-support-red" />
      ),
      title: accounts.otherMail?.connected ? "Email" : "Gmail",
      detail: "Your inbox, with an app password from your Google account. Takes a few minutes.",
      doneDetail: accounts.otherMail?.email ?? accounts.gmail.email ?? "Connected",
      action: <GmailConnect size="small" />,
    },
    login: {
      icon: <Power className="size-4 text-secondary" />,
      title: "Open DayBoard when you log in",
      detail: "Your day is ready each morning without having to remember to open it.",
      doneDetail: "On",
      action: (
        <Button
          size="small"
          disabled={login.setOpenAtLogin.isPending}
          onClick={() => login.setOpenAtLogin.mutate(true)}
        >
          Turn On
        </Button>
      ),
    },
    ai: {
      icon: <Sparkles className="size-4 text-secondary" />,
      title: "AI (optional)",
      detail:
        "The Assistant, briefings and mail sorting, with a subscription or API key you already have.",
      doneDetail: "On",
      action: (
        <Button size="small" onClick={() => void openSettings("ai")}>
          Set Up AI…
        </Button>
      ),
    },
  };

  return (
    <section
      aria-label="Set up DayBoard"
      data-testid="setup-checklist"
      className="flex min-w-0 flex-col gap-1 rounded-xl bg-well px-2 pb-2 pt-1"
    >
      <div className="flex min-h-9 flex-wrap items-center gap-x-2 px-2">
        <Text variant="strong" as="h2">
          {empty ? "Set up DayBoard" : "Finish setting up"}
        </Text>
        <Text variant="small" color="secondary" className="tabular-nums">
          {done} of {total} done
        </Text>
        {!empty && onFinish ? (
          <Button size="small" variant="transparent" className="ml-auto" onClick={onFinish}>
            Hide
          </Button>
        ) : null}
      </div>
      {empty ? (
        <Text as="p" color="secondary" className="px-2 pb-1">
          Nothing is connected yet, so your day is empty. Apple Reminders and iCloud Calendars take
          one click each and no sign-in.
        </Text>
      ) : null}
      <ul className="flex flex-col">
        {steps.map((step) => (
          <StepRow key={step.id} done={step.done} {...rows[step.id]} />
        ))}
      </ul>
      {menuBar ? (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-2 pt-1">
          <Text as="p" variant="small" color="secondary" className="min-w-0">
            DayBoard also sits in the menu bar at the top of your screen: click its icon for today’s
            agenda, even when this window is closed.
          </Text>
          <Button
            size="small"
            variant="transparent"
            className="-mr-2 shrink-0"
            onClick={showMenuBarPanel}
          >
            Show Me
          </Button>
        </div>
      ) : null}
    </section>
  );
}

interface StepRowProps {
  done: boolean;
  icon: React.ReactNode;
  title: string;
  detail: string;
  doneDetail: string;
  action: React.ReactNode;
}

function StepRow({ done, icon, title, detail, doneDetail, action }: StepRowProps) {
  return (
    <li className="flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-1.5">
      <span className="flex size-7 shrink-0 items-center justify-center gap-0.5 rounded-lg border border-separator bg-background">
        {icon}
      </span>
      <div className="flex min-w-0 flex-1 basis-56 flex-col">
        <Text variant="strong" className={cn(done && "text-secondary")}>
          {title}
        </Text>
        <Text variant="small" color="secondary">
          {done ? doneDetail : detail}
        </Text>
      </div>
      <div className="flex shrink-0 items-center">
        {done ? (
          <span className="inline-flex items-center gap-1.5 text-small font-medium text-support-green">
            <CircleCheck className="size-4" aria-hidden="true" />
            Done
          </span>
        ) : (
          action
        )}
      </div>
    </li>
  );
}
