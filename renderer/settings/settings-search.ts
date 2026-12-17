import type { SettingsTab } from "@shared/settings-navigation";
import { isAppStoreBuild } from "../../shared/app-store-build";

type SearchEntry = {
  tab: SettingsTab;
  title: string;
  target?: string;
  keywords: string;
};

export const SETTINGS_SEARCH: readonly SearchEntry[] = [
  { tab: "general", title: "Profile", target: "profile", keywords: "avatar picture name" },
  {
    tab: "general",
    title: "Appearance",
    target: "appearance",
    keywords: "theme dark light system accent color density compact inbox rows open details",
  },
  {
    tab: "general",
    title: "Startup & Refresh",
    target: "startup",
    keywords: "start at login launch automatically default view background refresh",
  },
  {
    tab: "general",
    title: "Data",
    target: "data",
    keywords: "Gmail inbox size calendar range history",
  },
  {
    tab: "general",
    title: "Mail notifications",
    target: "mail",
    keywords: "Gmail inbox alerts snoozes follow ups dock badge",
  },
  {
    tab: "sources",
    title: "DayBoard Sources",
    target: "sources",
    keywords: "show hide source colors email tasks from email go to",
  },
  {
    tab: "sources",
    title: "Google Calendars",
    target: "calendars",
    keywords: "calendar primary accounts events",
  },
  {
    tab: "sources",
    title: "iCloud Calendars",
    target: "mac-calendars",
    keywords: "Apple Mac calendar access events default",
  },
  {
    tab: "sources",
    title: "Sync Reminders and Google Tasks",
    target: "list-sync",
    keywords: "apple reminders list pairs synchronize lists sync now tasks",
  },
  {
    tab: "sources",
    title: "Accounts and lists",
    keywords: "connect disconnect Google Gmail Apple Reminders permissions inbox tasks calendar",
  },
  {
    tab: "ai",
    title: "AI Features",
    target: "ai-features",
    keywords: "enable disable weekly review meeting prep transcription quick capture assistant",
  },
  {
    tab: "ai",
    title: "Default provider",
    target: "provider",
    keywords:
      "model API key Claude OpenAI Google Gemini Grok reasoning effort fast mode" +
      (isAppStoreBuild ? "" : " ChatGPT via Codex sign in subscription"),
  },
  { tab: "ai", title: "Reply language", target: "language", keywords: "Dutch English translation" },
  {
    tab: "mcp",
    title: "MCP Servers",
    target: "mcp",
    keywords: "model context protocol tools custom servers connect URL command",
  },
  {
    tab: "license",
    title: "License",
    keywords: "Pro activation trial key purchase plan subscription move Mac",
  },
  {
    tab: "updates",
    title: "App updates",
    target: "updates",
    keywords: "installed version update download automatically check what's new",
  },
  { tab: "updates", title: "Feedback", target: "feedback", keywords: "report bug support contact" },
  {
    tab: "updates",
    title: "Usage check-in",
    target: "usage",
    keywords: "privacy analytics telemetry opt out",
  },
];

const normalize = (value: string) =>
  value
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

export function searchSettings(query: string, tabs: readonly SettingsTab[]) {
  const normalized = normalize(query);
  if (!normalized) return [];
  const words = normalized.split(" ");
  return SETTINGS_SEARCH.filter(({ tab, title, keywords }) => {
    const haystack = normalize(`${title} ${keywords}`);
    return tabs.includes(tab) && words.every((word) => haystack.includes(word));
  }).sort((a, b) => {
    const rank = (entry: SearchEntry) => {
      const title = normalize(entry.title);
      if (title === normalized) return 0;
      if (title.includes(normalized)) return 1;
      if (words.every((word) => title.includes(word))) return 2;
      return 3;
    };
    return rank(a) - rank(b);
  });
}
