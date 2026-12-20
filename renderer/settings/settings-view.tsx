import { useEffect, useRef, useState } from "react";
import {
  BadgeCheck,
  Layers,
  RefreshCw,
  Search,
  Server,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import {
  FieldLayout,
  Input,
  ScrollArea,
  Tabs,
  TabsContent,
  TabsRoot,
  TabsTrigger,
  Toolbar,
  ToolbarContent,
  ToolbarRow,
  ToolbarTitle,
} from "@renderer/ui";

import { searchSettings } from "./settings-search";
import { useAppearanceSync } from "../lib/appearance";
import { useAccounts, useBackendSync } from "../lib/queries";
import { useSettings } from "../lib/settings";
import { AITab } from "./ai-tab";
import { GeneralTab } from "./general-tab";
import { McpTab } from "./mcp-tab";
import { SourcesTab } from "./sources-tab";
import { LicenseTab } from "./license-tab";
import { UpdatesTab } from "./updates-tab";
import { UsageCheckInSettings, useUsageCheckInStatus } from "./usage-settings";
import { FeedbackSettings } from "./feedback-settings";
import { isAppStoreBuild } from "@shared/app-store-build";
import { isSettingsTab as isKnownTab, type SettingsTab } from "@shared/settings-navigation";

// The App Store edition sells through the App Store, so it has no License tab.
const isSettingsTab = (value: unknown): value is SettingsTab =>
  isKnownTab(value) && !(isAppStoreBuild && value === "license");

const TAB_CONTENT_CLASS = "mx-auto flex w-full max-w-[40rem] flex-col gap-7 px-5 pb-8 pt-1";

const SECTIONS = [
  { id: "general", title: "General", icon: SlidersHorizontal },
  { id: "sources", title: "Sources", icon: Layers },
  { id: "ai", title: "AI", icon: Sparkles },
  { id: "mcp", title: "MCP Servers", icon: Server },
  { id: "license", title: "License", icon: BadgeCheck },
  { id: "updates", title: "Updates", icon: RefreshCw },
] as const satisfies readonly { id: SettingsTab; title: string; icon: unknown }[];

const NAV_ITEM_CLASS =
  "h-8 w-full justify-start gap-2 rounded-md px-2 text-regular font-normal text-primary hover:bg-list-hover " +
  "data-[state=active]:bg-list-selection data-[state=active]:font-semibold data-[state=active]:shadow-none";

export function SettingsView() {
  const [query, setQuery] = useState("");
  const searchInput = useRef<HTMLInputElement>(null);
  const pendingDestination = useRef<{
    tab: SettingsTab;
    target?: string;
    fallback?: string;
  } | null>(null);
  useBackendSync();
  useAppearanceSync();
  const [tab, setTab] = useState<SettingsTab>(() => {
    const requested = window.location.hash.slice(1);
    return isSettingsTab(requested) ? requested : "general";
  });
  useEffect(
    () =>
      window.dayboard.ipc.onNotification("settings:selectTab", (payload) => {
        const requested =
          payload && typeof payload === "object" && "tab" in payload ? payload.tab : undefined;
        if (isSettingsTab(requested)) setTab(requested);
      }),
    [],
  );

  // Close settings window on Escape, unless an interactive element is focused or a popover is open
  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (event.defaultPrevented) return;

      const el = document.activeElement;
      if (
        el instanceof HTMLInputElement ||
        el instanceof HTMLTextAreaElement ||
        el instanceof HTMLSelectElement ||
        (el instanceof HTMLElement && el.isContentEditable)
      ) {
        return;
      }

      if (document.querySelector("[data-radix-popper-content-wrapper], [role='dialog']")) {
        return;
      }

      event.preventDefault();
      window.dayboard.ipc.invoke("window:closeSettings");
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  useEffect(() => {
    const destination = pendingDestination.current;
    if (query || !destination || destination.tab !== tab) return;
    let frame = window.requestAnimationFrame(() => {
      pendingDestination.current = null;
      const find = (target?: string) =>
        target ? document.getElementById(`settings-search-${target}`) : null;
      const focus = () => {
        const field = find(destination.target) ?? find(destination.fallback);
        const target = field ?? document.getElementById("settings-section-title");
        target?.focus({ preventScroll: true });
        field?.scrollIntoView({ block: "nearest" });
      };
      // A collapsed section: its "show" button opens it, and React renders that after the click.
      const reveal =
        destination.target && !find(destination.target)
          ? document.querySelector<HTMLElement>(
              `[data-settings-search-reveal="${destination.target}"]`,
            )
          : null;
      if (!reveal) return focus();
      reveal.click();
      frame = window.requestAnimationFrame(focus);
    });
    return () => window.cancelAnimationFrame(frame);
  }, [query, tab]);

  const sections = SECTIONS.filter((section) => isSettingsTab(section.id));
  const matches = searchSettings(
    query,
    sections.map(({ id }) => id),
  );
  // Match the conditional sections in AI, Sources and Updates before offering a jump.
  const settings = useSettings().data;
  const accounts = useAccounts(
    matches.some(({ target }) => target === "calendars" || target === "list-sync"),
  ).data;
  const usage = useUsageCheckInStatus(matches.some(({ target }) => target === "usage")).data;
  const results = matches.filter(({ tab, target }) => {
    if (!settings && (tab === "ai" || tab === "general" || target === "usage")) return false;
    if (target === "usage") return usage?.available;
    if (target === "calendars") return accounts?.google.connected;
    if (target === "list-sync")
      return accounts?.google.connected && accounts.reminders === "full-access";
    if (
      target === "language" ||
      target === "ai-feature-list" ||
      (target === "provider" && isAppStoreBuild)
    )
      return settings && (settings.ai.enabled || !settings.ai.providerChosen);
    return true;
  });
  function openResult(result: (typeof results)[number]) {
    setTab(result.tab);
    pendingDestination.current = result;
    setQuery("");
  }
  return (
    <TabsRoot
      value={tab}
      orientation="vertical"
      onValueChange={(value) => {
        if (isSettingsTab(value)) setTab(value);
      }}
      className="flex h-full"
    >
      <div className="flex w-[11.5rem] shrink-0 flex-col overflow-y-auto border-r border-separator/60 bg-background-secondary px-2 pt-3">
        <div
          role="search"
          aria-label="Settings search"
          className="mb-3 px-1"
          onKeyDown={(event) => {
            if (event.key === "Escape" && query && !event.nativeEvent.isComposing) {
              event.preventDefault();
              setQuery("");
              searchInput.current?.focus();
            }
          }}
        >
          <div className="relative">
            <Search
              aria-hidden="true"
              className="pointer-events-none absolute left-2 top-1/2 size-4 -translate-y-1/2 text-secondary"
            />
            <Input
              ref={searchInput}
              type="search"
              aria-label="Search settings"
              placeholder="Search settings"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return;
                if (event.key === "Enter" && results[0]) {
                  event.preventDefault();
                  openResult(results[0]);
                }
              }}
              className="h-8 pl-8"
            />
          </div>
          {query.trim() ? (
            <div className="mt-1">
              <p
                role="status"
                className={results.length ? "sr-only" : "px-2 py-2 text-small text-secondary"}
              >
                {results.length ? `${results.length} settings found` : "No settings found"}
              </p>
              <ul aria-label="Matching settings" className="flex flex-col gap-0.5">
                {results.map((result) => (
                  <li key={result.title}>
                    <button
                      type="button"
                      onClick={() => openResult(result)}
                      className="w-full rounded-md px-2 py-1 text-left text-small text-primary hover:bg-list-hover focus-visible:outline focus-visible:outline-2"
                    >
                      <span className="block">{result.title}</span>
                      <span className="block text-secondary">
                        {sections.find(({ id }) => id === result.tab)?.title}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </div>
        <Tabs
          variant="transparent"
          aria-label="Settings sections"
          className="h-auto flex-col items-stretch gap-0.5 rounded-none p-0"
        >
          {sections.map(({ id, title, icon: Icon }) => (
            <TabsTrigger key={id} value={id} className={NAV_ITEM_CLASS}>
              <span
                aria-hidden="true"
                className="flex size-6 shrink-0 items-center justify-center rounded-md bg-control-subtle text-secondary"
              >
                <Icon className="size-[15px]" strokeWidth={1.75} />
              </span>
              {title}
            </TabsTrigger>
          ))}
        </Tabs>
      </div>
      <ScrollArea
        className="h-full min-w-0 flex-1"
        toolbar={
          <Toolbar inset="none">
            <ToolbarRow className="mx-auto w-full max-w-[40rem] px-8">
              <ToolbarContent>
                <ToolbarTitle
                  as="h1"
                  id="settings-section-title"
                  tabIndex={-1}
                  className="text-[17px] font-semibold"
                >
                  {sections.find((section) => section.id === tab)?.title}
                </ToolbarTitle>
              </ToolbarContent>
            </ToolbarRow>
          </Toolbar>
        }
      >
        <FieldLayout layout="row">
          <TabsContent value="general" className={TAB_CONTENT_CLASS}>
            <GeneralTab />
          </TabsContent>
          <TabsContent value="sources" className={TAB_CONTENT_CLASS}>
            <SourcesTab />
          </TabsContent>
          <TabsContent value="ai" className={TAB_CONTENT_CLASS}>
            <AITab />
          </TabsContent>
          <TabsContent value="mcp" className={TAB_CONTENT_CLASS}>
            <McpTab />
          </TabsContent>
          {isAppStoreBuild ? null : (
            <TabsContent value="license" className={TAB_CONTENT_CLASS}>
              <LicenseTab />
            </TabsContent>
          )}
          <TabsContent value="updates" className={TAB_CONTENT_CLASS}>
            <UpdatesTab />
            <FeedbackSettings />
            <UsageCheckInSettings />
          </TabsContent>
        </FieldLayout>
      </ScrollArea>
    </TabsRoot>
  );
}
