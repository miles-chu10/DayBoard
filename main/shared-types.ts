import type { RequestUsage } from "../shared/ai-usage.js";
import type { AILanguage } from "../shared/ai-language.js";
import type { MailProviderId, MailServer } from "../shared/mail-providers.js";

// Types shared by the backend handlers and the renderer (renderer imports these type-only).

export type RemindersAccess =
  | "not-determined"
  | "denied"
  | "restricted"
  | "full-access"
  | "unknown";

export type SourceId = "tasks" | "reminders" | "mail" | "calendar";
export type SourceColor = "blue" | "green" | "orange" | "red" | "purple" | "magenta" | "yellow";
/**
 * claude/codex/gemini/grok: subscriptions through Claude Code, Codex, Antigravity (agy),
 * xAI's Grok Build · the rest: pay-per-use API keys.
 */
export type AIProvider = CliProviderId | ApiProviderId;
export type CliProviderId = "claude" | "codex" | "gemini" | "grok";
export type ApiProviderId =
  | "openai"
  | "anthropic"
  | "google"
  | "xai"
  | "mistral"
  | "deepseek"
  | "groq"
  | "openrouter";
export type AIFeature =
  | "briefing"
  | "autoBriefing"
  | "prioritize"
  | "triage"
  | "replyDrafts"
  | "capture"
  | "assistant"
  | "meetingPrep"
  | "weeklyReview";
export type AccentColor =
  | "system"
  | "blue"
  | "purple"
  | "pink"
  | "red"
  | "orange"
  | "yellow"
  | "green"
  | "teal"
  | "graphite";
export type Density = "default" | "compact";
export type DetailView = "dialog" | "inline" | "sidebar";
export type MailRows = "line" | "preview";
export type LaunchView = "today" | "agenda" | SourceId | "assistant" | "review";
export type CalendarRange =
  | "today"
  | "today-tomorrow"
  | "next-3-days"
  | "this-week"
  | "next-7-days"
  | "next-14-days"
  | "this-month";
export type ClaudeModel =
  | "default"
  | "fable"
  | "opus"
  | "sonnet"
  | "haiku"
  | "opus[1m]"
  | "sonnet[1m]";
export type ClaudeEffort = "default" | "low" | "medium" | "high" | "xhigh" | "max";

export interface AppSettings {
  general: {
    launchView: LaunchView;
    /** Shown in the sidebar and given to the Assistant; empty uses the Google account name. */
    userName: string;
    /** 0 = manual refresh only */
    refreshMinutes: number;
    /** "system" follows the macOS accent color. */
    accent: AccentColor;
    /** Row height and spacing across views. */
    density: Density;
    /** Where item details open: pop-up window, inline under the row, or a right-hand panel. */
    detailView: DetailView;
    /** Inbox rows: one line each, or three lines with a preview of the message. */
    mailRows: MailRows;
    /** The sidebar's views: their order, which are hidden (Home never is), and count pills. */
    sidebar: { order: SidebarView[]; hidden: SidebarView[]; counts: boolean };
    /** The first-run welcome was finished or skipped; settings saved before it existed count as done. */
    onboarded: boolean;
    /** Home lists the setup steps still open. On for a new install until it's hidden there. */
    setupChecklist: boolean;
  };
  sources: Record<SourceId, { enabled: boolean; color: SourceColor }>;
  mail: {
    maxMessages: number;
    /** Triage new mail as it arrives when AI and the triage feature are on. */
    autoTriage: boolean;
    /** Seconds a sent email waits before it goes, so Undo can stop it; 0 sends at once. */
    undoSendSeconds: UndoSendSeconds;
    /** Default for "Remind me if no reply". */
    followUpDays: number;
    /** Where tasks made from an email (suggested tasks, Add task) are saved. */
    tasksTo: EmailTaskTarget;
  };
  calendar: {
    range: CalendarRange;
    /**
     * Per-calendar override; calendars without an entry use their default visibility. Mac Calendar
     * calendars are keyed `apple:<EventKit calendar id>`.
     */
    visibility: Record<string, boolean>;
    /** Where new events go: "" chooses automatically, "google" or an `apple:` calendar ID. */
    newEvents: string;
  };
  /** Per-list visibility for Google Tasks lists and Apple Reminders lists; a missing entry is shown. */
  lists: {
    tasks: Record<string, boolean>;
    reminders: Record<string, boolean>;
  };
  /** Two-way sync between one Apple Reminders list and one Google Tasks list. Off by default. */
  listSync: {
    enabled: boolean;
    /** Google Tasks list ID; "" until one is chosen. */
    taskListId: string;
    /** EventKit Reminders list (calendar) ID; "" until one is chosen. */
    reminderListId: string;
  };
  privacy: {
    /** Anonymous daily check-in with the license service (release builds only). */
    usageCheckIn: boolean;
  };
  /** Local MCP server for external clients such as Claude Code and Codex. */
  mcpServer: {
    enabled: boolean;
    /** Expose tools that change tasks, reminders, events, or email. */
    allowWrites: boolean;
  };
  ai: {
    enabled: boolean;
    /** False until a standalone provider was selected; legacy Glaze settings stay unconfigured. */
    providerChosen: boolean;
    provider: AIProvider;
    claudeModel: ClaudeModel;
    claudeEffort: ClaudeEffort;
    /** Claude Code fast mode (faster output on supported models). */
    claudeFast: boolean;
    /** Codex model slug; empty uses Codex's recommended default. */
    codexModel: string;
    /** Codex reasoning effort; empty uses the model default. */
    codexEffort: string;
    /** Codex catalog service tier id (e.g. "priority" for Fast); empty is standard. */
    codexServiceTier: string;
    /** Antigravity model name; empty uses its default. */
    geminiModel: string;
    /** Model ID per API-key provider; empty picks the newest listed model. */
    apiModels: Record<ApiProviderId, string>;
    /** One-click features' reasoning effort per API-key provider; missing is the model default. */
    apiEffort: Partial<Record<ApiProviderId, string>>;
    /** Provider the Assistant uses; empty follows `provider` (the default for all features). */
    assistantProvider: AIProvider | "";
    /**
     * Reasoning effort the Assistant composer sets, per provider. Missing or empty is the model
     * default; one-click features use `claudeEffort`, `codexEffort` and `apiEffort` instead.
     */
    assistantEffort: Partial<Record<AIProvider, string>>;
    useMcpInAssistant: boolean;
    /** Let meeting prep and the daily briefing call the user's enabled custom MCP servers (e.g. Google Drive). */
    useMcpInPrep: boolean;
    assistantPermission: AssistantPermission;
    /** Saved preferences go into Assistant and reply-draft prompts, and edits to drafts teach new ones. */
    memory: boolean;
    /** Language every AI reply is written in (shared/ai-language.ts); "" leaves it to the model. */
    replyLanguage: AILanguage;
    features: Record<AIFeature, boolean>;
  };
  /** Quick Capture panel, menu-bar Agenda and meeting helpers. */
  system: SystemSettings;
}

export type EmailTaskTarget = "tasks" | "reminders";

export type NotifyMinutesBefore = 1 | 2 | 5 | 10;
export type UndoSendSeconds = 0 | 5 | 10 | 20 | 30;
export const UNDO_SEND_SECONDS: readonly UndoSendSeconds[] = [0, 5, 10, 20, 30];
export const FOLLOW_UP_DAYS: readonly number[] = [1, 2, 3, 5, 7, 14];

export interface SystemSettings {
  /** Global hotkey that opens the Quick Capture panel over any app. */
  quickCapture: { enabled: boolean; hotkey: string };
  menuBar: { enabled: boolean };
  meetings: {
    upNext: boolean;
    notify: boolean;
    notifyMinutesBefore: NotifyMinutesBefore;
    /** Offer to pull notes from a configured Granola MCP server after meetings. */
    notesImport: boolean;
  };
  /** Mail notifications: none, snoozes and unanswered follow-ups, or every new email too. */
  mailNotifications: MailNotifications;
  /** What the Dock icon's badge counts. */
  dockBadge: DockBadge;
}

/** The sidebar's main views, in their default order (the AI group stays as it is). */
export const SIDEBAR_VIEWS = [
  "home",
  "agenda",
  "calendar",
  "mail",
  "tasks",
  "reminders",
  "notes",
] as const;
export type SidebarView = (typeof SIDEBAR_VIEWS)[number];

export type MailNotifications = "off" | "reminders" | "all";
export const MAIL_NOTIFICATIONS: readonly MailNotifications[] = ["off", "reminders", "all"];
export type DockBadge = "off" | "waiting" | "unread";
export const DOCK_BADGES: readonly DockBadge[] = ["off", "waiting", "unread"];

export interface CodexModelInfo {
  slug: string;
  name: string;
  description: string;
  defaultEffort: string | null;
  efforts: { effort: string; description: string }[];
  tiers: { id: string; name: string; description: string }[];
  contextWindow: number | null;
}

export interface SettingsChangedEvent {
  settings: AppSettings;
  /** True when a change affects which source data is fetched. */
  dataChanged: boolean;
}

/** Broadcast on `data:changed` when an MCP client changes a source's items. */
/**
 * A reply to one message, or a new email; recipients are comma-separated addresses.
 * `expectedScope` is the account the email was written in: a send from any other is refused.
 */
export type MailSendRequest = { expectedScope: string } & (
  | { kind: "reply"; id: string; body: string; cc?: string }
  | { kind: "new"; to: string; subject: string; body: string; cc?: string }
);

export interface MailSendTicket {
  id: string;
  /** When the email leaves the outbox, in ms since the epoch. */
  sendAt: number;
  /** True while Undo (`mail:cancelSend`) can still stop it. */
  held: boolean;
  /** Addresses the server refused when the email was sent at once and went to the others. */
  refused?: string[];
}

/** Broadcast on `mail:sendResult` when a held email was sent or failed. */
export type MailSendResult =
  | { id: string; ok: true; refused?: string[] }
  | { id: string; ok: false; error: string };

export type MailScheduleKind = "snooze" | "follow-up";

/** A snoozed email or a "remind me if no reply" follow-up (`mail:schedule`). */
export interface MailScheduleEntry {
  kind: MailScheduleKind;
  messageId: string;
  threadId: string;
  subject: string;
  from: string;
  fromEmail: string;
  createdAt: number;
  dueAt: number;
  /** Follow-ups only: nobody replied by `dueAt`; it waits on the user until a reply or dismissal. */
  due?: boolean;
}

/** One DayBoard MCP tool call (`agent:activity`). Arguments and results are never kept. */
export interface AgentActivityEntry {
  id: string;
  at: number;
  tool: string;
  /** "Assistant" for DayBoard's own Assistant, otherwise the MCP client's name. */
  client: string;
  write: boolean;
  ok: boolean;
  error?: string;
  durationMs: number;
}

export type MemorySource = "you" | "agent" | "learned";

/** A preference the user saved or DayBoard learned (`memory:list`). */
export interface AgentMemory {
  id: string;
  text: string;
  source: MemorySource;
  createdAt: number;
}

export interface UsageCount {
  runs: number;
  inputTokens: number;
  outputTokens: number;
}

/** AI requests DayBoard made on one local day, by model (`usage:days`). */
export interface UsageDay {
  date: string;
  models: Record<string, UsageCount>;
}

export interface Note {
  id: string;
  title: string;
  body: string;
  createdAt: number;
  updatedAt: number;
}

export interface DataChangedEvent {
  source: SourceId;
}

export interface McpServerConfig {
  id: string;
  name: string;
  enabled: boolean;
  transport: "stdio" | "http";
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
}

export interface McpTestResult {
  ok: boolean;
  tools: string[];
  error: string | null;
}

/**
 * How a subscription sign-in started: waiting on the browser (the CLI opened its sign-in page,
 * `url` is that page when it printed one), in a Terminal window, or already finished.
 */
export type CliSignInStart =
  | { kind: "browser"; url: string | null }
  | { kind: "terminal" }
  | { kind: "signed-in" };

export type ProviderStatus =
  | {
      ok: true;
      version: string;
      /** From the CLI's own sign-in record; null when it can't tell without a request. */
      signedIn?: boolean | null;
      /** The subscription account's email, when the CLI reports one. */
      account?: string;
    }
  | {
      ok: false;
      reason: "missing" | "not-logged-in" | "other-login" | "failed";
      message: string;
    };

/** A Google source that needs its own permission on Google's consent screen. */
export type GoogleAccess = "tasks" | "calendar";

export interface GoogleAccountStatus {
  hasCredentials: boolean;
  connected: boolean;
  email: string | null;
  clientIdHint: string | null;
  /** Sources the signed-in user didn't allow on Google's consent screen. */
  missingAccess: GoogleAccess[];
}

/** Gmail connects over IMAP and SMTP with an app password for the signed-in Google account. */
export interface GmailAccountStatus {
  connected: boolean;
  /** The address the app password belongs to; always the signed-in Google account. */
  email: string | null;
  /** Gmail turned the saved app password down, for example after a Google password change. */
  rejected: boolean;
}

/** An email account other than Gmail. While one is saved, DayBoard's mail comes from it. */
export interface MailAccountStatus {
  connected: boolean;
  email: string | null;
  /** The server turned the saved password down. */
  rejected: boolean;
  /** An account is saved, but this Mac couldn't decrypt it. Mail stops until it can. */
  unreadable?: boolean;
  provider: MailProviderId | null;
  /** What drafts, snoozes and follow-ups from this account carry; null when there is none. */
  scope: string | null;
  /** How it signs in, so a new password doesn't mean typing these again. */
  imap?: MailServer;
  smtp?: MailServer;
  /** Only when it isn't the email address. */
  username?: string;
}

export interface AccountsStatus {
  /** The full name on this Mac's user account, when it has one. Never set in demo mode. */
  macName?: string;
  google: GoogleAccountStatus;
  gmail: GmailAccountStatus;
  /** Missing in a status saved by a version that only had Gmail. */
  otherMail?: MailAccountStatus;
  reminders: RemindersAccess;
  /** Access to the Mac's Calendar app (iCloud, Exchange and other accounts set up there). */
  calendar: RemindersAccess;
}

export interface SourceCoverage {
  /** False only when the bounded fetch reached a documented cap. */
  complete: boolean;
  /** What prevented a complete result when `complete` is false. */
  reason?: "item-cap" | "list-cap" | "calendar-cap";
  /** Number of returned items. */
  loaded: number;
}

export type SourceResult<T> =
  | {
      state: "ok";
      items: T[];
      /** Present for bounded remote-source listings. */
      coverage?: SourceCoverage;
      /** ISO timestamp of the most recent successful renderer fetch. */
      refreshedAt?: string;
      /** A refresh failed after the items above were successfully loaded. */
      refreshError?: string;
      /** Shown from the launch cache: what the last session had, until a refresh replaces it. */
      savedCopy?: true;
    }
  | { state: "needs-setup" }
  | { state: "not-connected" }
  /** Signed in, but the user left this source's permission unticked at Google. */
  | { state: "not-granted" }
  /** Signed in with Google, but Gmail has no working app password yet. */
  | { state: "mail-not-connected" }
  | { state: "no-access"; access: RemindersAccess }
  | { state: "disabled" };

export interface TaskItem {
  id: string;
  listId: string;
  listTitle: string;
  title: string;
  notes: string | null;
  /** YYYY-MM-DD */
  due: string | null;
  completed: boolean;
  completedAt: string | null;
}

export interface ReminderItem {
  /** Provider succeeded, but its local relationship metadata still needs saving. */
  agendaSaveError?: string;
  /** Calendar-qualified provider identity when available; `ref` is a mutable transport reference. */
  identity: string;
  ref: string;
  /** The EventKit list (calendar) identifier. */
  listId?: string;
  listTitle: string;
  title: string;
  notes: string | null;
  /** YYYY-MM-DD */
  dueDate: string | null;
  /** HH:mm */
  dueTime: string | null;
  priority: number;
  completed: boolean;
  completedAt: string | null;
  /** EventKit exposes a recurring series as its next incomplete occurrence. */
  recurring: boolean;
}

export interface MailItem {
  id: string;
  threadId: string;
  from: string;
  fromEmail: string;
  subject: string;
  snippet: string;
  date: string;
  unread: boolean;
}

export interface CalendarEventItem {
  id: string;
  title: string;
  /** ISO date-time, or YYYY-MM-DD for all-day events */
  start: string;
  end: string;
  allDay: boolean;
  location: string | null;
  description: string | null;
  htmlLink: string | null;
  meetLink: string | null;
  calendarId: string;
  calendarName: string;
  calendarColor: string | null;
  attendees: string[];
  /** On the account's primary calendar (including the legacy "primary" fallback). */
  primaryCalendar?: boolean;
  /** The connected account organizes or is invited to this event. */
  selfInvited?: boolean;
  /** The account's own reply; read only from the primary calendar's copy. */
  selfResponse?: "accepted" | "declined" | "tentative" | "needsAction" | null;
  /** Shared by every copy of the event across calendars (and every occurrence of a series). */
  iCalUID?: string;
  /** Where the event lives; a missing value is Google Calendar. */
  provider?: "google" | "apple";
  /** True for events on a Mac calendar that can't be changed, such as a subscribed one. */
  readOnly?: boolean;
}

export interface GoogleCalendarInfo {
  id: string;
  name: string;
  color: string | null;
  primary: boolean;
  defaultVisible: boolean;
}

/** A Google Tasks list or an Apple Reminders list, for choosing which ones appear. */
export interface ItemListInfo {
  id: string;
  title: string;
  color?: string | null;
}

/** A calendar from the Mac's Calendar app, such as an iCloud calendar. */
export interface MacCalendarInfo {
  /** `apple:<EventKit calendar id>`, the key used for visibility and new events. */
  id: string;
  name: string;
  color: string | null;
  /** The account the calendar belongs to, as named in Internet Accounts, such as "iCloud". */
  account: string | null;
  defaultVisible: boolean;
  /** False for subscribed, birthday and other read-only calendars. */
  writable: boolean;
  /** The calendar seems to be a Google account that DayBoard may already show. */
  google: boolean;
}

export interface MacCalendarsResult {
  access: RemindersAccess;
  calendars: MacCalendarInfo[];
}

export interface CalendarListResult {
  calendars: GoogleCalendarInfo[];
  /** True when the saved Google sign-in predates calendar-list access. */
  limited: boolean;
}

export interface ReviewData {
  since: string;
  tasks: SourceResult<TaskItem>;
  reminders: SourceResult<ReminderItem>;
  events: SourceResult<CalendarEventItem>;
}

export interface CreateTaskInput {
  title: string;
  notes?: string;
  due?: string;
  /** Google Tasks list; the default list when omitted. */
  listId?: string;
}

export interface CreateReminderInput {
  title: string;
  notes?: string;
  dueDate?: string;
  dueTime?: string;
  /** Reminders list; the default list when omitted. */
  listId?: string;
}

export interface CreateEventInput {
  title: string;
  date: string;
  startTime?: string;
  endTime?: string;
  timeZone: string;
  notes?: string;
}

export type AgendaTodoRef =
  | {
      /** Stable Google Task identity: `task:${listId}:${taskId}`. */
      key: string;
      source: "tasks";
      listId: string;
      taskId: string;
    }
  | {
      /** Stable local identity: `reminder:${identity}`; `ref` can be replaced by EventKit. */
      key: string;
      source: "reminders";
      identity: string;
      ref: string;
    };

export interface AgendaDuplicateLink {
  leftKey: string;
  rightKey: string;
  status: "accepted" | "dismissed";
}

export interface AgendaScheduledBlock {
  taskKey: string;
  eventId: string;
  date: string;
  startTime: string;
  endTime: string;
  /** Used only to make a repeated confirmation safe. */
  requestId?: string;
}

export interface AgendaState {
  focusKeys: string[];
  duplicateLinks: AgendaDuplicateLink[];
  scheduledBlocks: AgendaScheduledBlock[];
}

/** The backend owns the opaque scope; renderer cache keys must include it. */
export interface AgendaScopedState {
  scope: string;
  state: AgendaState;
}

export interface AgendaCreateBlockInput {
  /** UUID generated once when the user confirms the preview. */
  requestId: string;
  task: AgendaTodoRef;
  title: string;
  date: string;
  startTime: string;
  endTime: string;
  timeZone: string;
  notes?: string;
}

export interface AssistantMessageInput {
  role: "user" | "assistant";
  content: string;
}

export type ToolCallStatus = "running" | "success" | "error";

export type AIStreamChunk =
  | { type: "delta"; text: string }
  /** The exact model serving this reply, as reported by the provider. */
  | { type: "meta"; model: AssistantModelInfo }
  /** Tokens for this turn; `contextWindow` is null when the provider doesn't publish it. */
  | {
      type: "usage";
      inputTokens: number;
      outputTokens: number;
      contextWindow: number | null;
      usage: RequestUsage;
    }
  | { type: "tool"; id: string; name?: string; status: ToolCallStatus };

/** `model` repeats the reply's last meta chunk, so the reply records it even if a chunk is lost. */
export type AssistantResult =
  | { text: string; usage?: RequestUsage; model?: AssistantModelInfo }
  | { blocked: string };

export interface AssistantModelInfo {
  provider: AIProvider;
  /** Human name, e.g. "GPT-5.6 Sol" or "Claude Opus". */
  name: string;
  /** Exact model ID when known (e.g. "gpt-5.6-sol", "claude-opus-4-..."). */
  id: string | null;
  fast: boolean;
  effort: string | null;
  contextWindow: number | null;
  /** How the reply's effort is described, e.g. "Max effort requested" or "Claude Code's effort". */
  effortLabel?: string | null;
}

/** read-only: never propose changes · ask: propose, user confirms · auto: add proposals directly. */
export type AssistantPermission = "read-only" | "ask" | "auto";

export interface AssistantAttachment {
  id: string;
  name: string;
  kind: "file" | "folder";
}

export interface OpenAIKeyStatus {
  configured: boolean;
  /** Last four characters, for recognition only. */
  hint: string | null;
}

export type ApiKeyStatuses = Record<ApiProviderId, OpenAIKeyStatus>;

export interface ApiModelInfo {
  id: string;
  name: string;
  contextWindow: number | null;
}

/** Whether each provider can be used right now (CLI installed or API key saved). */
export type ProviderAvailability = Record<AIProvider, boolean>;

export interface AssistantMcpServerInfo {
  id: string;
  name: string;
  builtIn: boolean;
  transport: "stdio" | "http";
  /** Command or URL host, without secrets. */
  target: string;
}

export interface AssistantMcpCheck {
  id: string;
  ok: boolean;
  tools: string[];
  error: string | null;
}

/** Where Reminders ↔ Google Tasks sync stands, for Settings. */
export interface ListSyncStatus {
  state: "off" | "needs-setup" | "waiting" | "ok" | "error";
  /** One sentence for Settings; empty when there is nothing to say. */
  message: string;
  /** ISO time of the last finished run, or null. */
  lastRunAt: string | null;
  /** Items synced as pairs for the current account. */
  pairs: number;
}
