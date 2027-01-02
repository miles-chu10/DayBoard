import { Outlet, useNavigate } from "@tanstack/react-router";
import * as React from "react";
import { SplitView, useSplitView } from "@renderer/ui";
import { useTheme } from "@renderer/hooks";
import type { LaunchView } from "@main/shared-types";

import { AppSidebar } from "../components/app-sidebar";
import { CaptureProvider } from "../components/capture-dialog";
import { MeetingPrepProvider } from "../components/meeting-prep-dialog";
import { CommandMenu } from "../components/command-menu";
import { ComposeProvider } from "../components/compose-dialog";
import { SubscriptionsProvider } from "../components/subscriptions-dialog";
import { RightPane, useRightPaneContent } from "../components/right-pane";
import { ShellProvider } from "../components/shell";
import { useHistoryShortcuts } from "../components/history-nav";
import { useAppearanceSync } from "../lib/appearance";
import { useAgendaState, useBackendSync } from "../lib/queries";
import { useSettingsEditor } from "../lib/settings";
import { OnboardingDialog } from "../components/onboarding-dialog";
import { invoke } from "../lib/ipc";
import { TabStrip, TabsProvider } from "../components/tab-strip";
import { SettingsRecoveryNotice } from "../components/settings-recovery-notice";
import { SavedCopyNotice } from "../components/saved-copy-notice";
import { WhatsNewDialog } from "../components/whats-new-dialog";
import { useWhatsNewState, type WhatsNewState } from "../lib/whats-new";
import { useQueryClient } from "@tanstack/react-query";

const LAUNCH_ROUTE: Record<
  LaunchView,
  "/" | "/agenda" | "/tasks" | "/reminders" | "/mail" | "/calendar" | "/assistant" | "/review"
> = {
  today: "/",
  agenda: "/agenda",
  tasks: "/tasks",
  reminders: "/reminders",
  mail: "/mail",
  calendar: "/calendar",
  assistant: "/assistant",
  review: "/review",
};

const ROUTE_BY_PATH: Record<string, (typeof LAUNCH_ROUTE)[LaunchView]> = Object.fromEntries(
  Object.values(LAUNCH_ROUTE).map((route) => [route, route]),
);

export function RootView() {
  useTheme();
  useBackendSync();
  // Every route can create or change source items. Hydrate the backend-owned
  // account scope before those actions, including direct launch into Sources.
  useAgendaState();
  useAppearanceSync();
  useHistoryShortcuts();

  const { settings, edit } = useSettingsEditor();
  const navigate = useNavigate();
  const launched = React.useRef(false);
  // A new install shows the welcome until it's finished or skipped; Help reopens it.
  const [welcomeRequested, setWelcomeRequested] = React.useState(false);
  const welcomeOpen = welcomeRequested || settings?.general.onboarded === false;
  // What's New opens once after an update, and again from Help or Settings.
  const queryClient = useQueryClient();
  const whatsNewState = useWhatsNewState();
  const [whatsNewRequested, setWhatsNewRequested] = React.useState(false);
  const whatsNewVersion =
    !welcomeOpen && (whatsNewRequested || whatsNewState.data?.show)
      ? whatsNewState.data?.version
      : undefined;
  const closeWhatsNew = () => {
    setWhatsNewRequested(false);
    const state = whatsNewState.data;
    if (!state) return;
    if (state.show) {
      queryClient.setQueryData<WhatsNewState>(["whats-new"], { ...state, show: false });
      void invoke("whatsNew:seen", state.version).catch(() => undefined);
    }
  };
  const finishWelcome = () => {
    setWelcomeRequested(false);
    if (settings?.general.onboarded === false)
      edit((draft) => {
        draft.general.onboarded = true;
      });
  };

  // Panels and notifications open a view here: pulled once if this window opened for it, then
  // pushed while the window lives. Either one replaces the launch view.
  React.useEffect(() => {
    const go = (value: unknown) => {
      const target = value as {
        to?: unknown;
        prompt?: unknown;
        welcome?: unknown;
        item?: unknown;
        date?: unknown;
        whatsNew?: unknown;
      } | null;
      if (target?.whatsNew === true) setWhatsNewRequested(true);
      if (!target || typeof target.to !== "string" || !(target.to in ROUTE_BY_PATH)) return;
      launched.current = true;
      if (target.welcome === true) setWelcomeRequested(true);
      const to = ROUTE_BY_PATH[target.to];
      if (to === "/assistant" && typeof target.prompt === "string")
        void navigate({ to, search: { prompt: target.prompt } });
      else if ((to === "/agenda" || to === "/calendar") && typeof target.item === "string")
        void navigate({
          to,
          search: {
            item: target.item,
            date: typeof target.date === "string" ? target.date : undefined,
          },
        });
      else void navigate({ to });
    };
    void invoke<unknown>("app:takeNavigation").then(go, () => undefined);
    return window.dayboard.ipc.onNotification("app:navigate", go);
  }, [navigate]);

  // Open the launch view chosen in Settings, once per app session.
  React.useEffect(() => {
    if (!settings || launched.current) return;
    launched.current = true;
    const route = LAUNCH_ROUTE[settings.general.launchView];
    if (route !== "/") void navigate({ to: route });
  }, [settings, navigate]);

  return (
    <div className="h-full">
      <CaptureProvider>
        <ComposeProvider>
          <SubscriptionsProvider>
            <MeetingPrepProvider>
              <ShellProvider>
                <TabsProvider>
                  <Shell />
                </TabsProvider>
                {welcomeOpen ? <OnboardingDialog onDone={finishWelcome} /> : null}
                {whatsNewVersion ? (
                  <WhatsNewDialog version={whatsNewVersion} onClose={closeWhatsNew} />
                ) : null}
              </ShellProvider>
            </MeetingPrepProvider>
          </SubscriptionsProvider>
        </ComposeProvider>
      </CaptureProvider>
    </div>
  );
}

function Shell() {
  const pane = useRightPaneContent();
  return (
    <SplitView
      className="h-full"
      storageKey="productivity-shell"
      sidebar={<AppSidebar />}
      sidebarSize={{ default: 220, min: 180, max: 400 }}
      primarySize={{ min: 440 }}
      inspector={pane ? <RightPane content={pane} /> : undefined}
      inspectorSize={{ default: 360, min: 300, max: 560 }}
      inspectorCollapsed={false}
    >
      <CommandMenu />
      <div data-window-content className="flex h-full min-h-0 flex-col bg-background">
        <TabStrip />
        <SettingsRecoveryNotice />
        <SavedCopyNotice />
        <div className="min-h-0 flex-1">
          <Outlet />
        </div>
      </div>
      {/* After the page so its no-drag hit region wins: Chromium applies app-region rectangles in
          document order, and with the sidebar hidden this button sits over the page's drag header. */}
      <SidebarControl />
    </SplitView>
  );
}

/** Each view's header holds history and actions; the sidebar toggle stays beside the traffic lights. */
function SidebarControl() {
  const { toggleSidebar } = useSplitView();
  React.useEffect(() => {
    function keydown(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== "s" ||
        !event.metaKey ||
        !event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.repeat ||
        event.isComposing ||
        event.defaultPrevented ||
        document.querySelector('[role="dialog"], [role="alertdialog"]')
      )
        return;
      event.preventDefault();
      toggleSidebar();
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  }, [toggleSidebar]);
  return (
    <SplitView.SidebarToggle
      pinned={false}
      radius="rounded"
      className="fixed left-[92px] top-[12px] z-20"
    />
  );
}
