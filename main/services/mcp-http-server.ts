import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type Server } from "node:http";

import { ipcMain, logger } from "../platform/index.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { isInitializeRequest } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";

import { listCompletedTasks, listEventsBetweenWithCoverage, listTasks } from "./google-api.js";
import { createReplyDraft, getMessageBody, listInbox, modifyMessage } from "./gmail-imap.js";
import { GoogleAuthError, getGoogleStatus } from "./google-auth.js";
import {
  createReminder,
  getRemindersAccess,
  listCompletedReminders,
  listReminders,
  setReminderCompleted,
} from "./apple-reminders.js";
import { createAppleEvent, getCalendarAccess, listCalendarEvents } from "./apple-calendar.js";
import { calendarRangeDays } from "./calendar-range.js";
import { markGoogleTaskEvents, reconcileAgendaKeys } from "./agenda-store.js";
import { isDemoMode } from "./demo-data.js";
import { isValidMcpBearer } from "./mcp-access-key.js";
import { stableMcpPort } from "./mcp-port.js";
import { getSettings } from "./settings-store.js";
import { inShownLists } from "./list-visibility.js";
import { MAX_MEMORY_TEXT } from "./agent-memory.js";
import {
  addMemoryEntry,
  getNote,
  listMemories,
  listNotes,
  putNote,
  recordToolCall,
} from "./agent-stores.js";
import { trackPendingWrite } from "./pending-writes.js";
import { runAppOperation } from "./runtime-activity.js";
import type {
  AIProvider,
  CalendarEventItem,
  DataChangedEvent,
  McpServerConfig,
  Note,
  ReminderItem,
  SourceId,
} from "../shared-types.js";
import {
  aiMayReceiveGoogleData,
  isGoogleCalendarEvent,
  noteHasGoogleData,
} from "../../shared/ai-google-data.js";
import { newEventDestination } from "../../shared/apple-calendar.js";
import { replacementAgendaKey } from "../../shared/agenda-identities.js";

// Local MCP endpoint so MCP clients (Claude Code, Codex, …) can use the dashboard's
// sources through the app's own Google sign-in and Reminders access. Works only while
// the app is running.

const MAX_LIST = 100;
const MAX_BODY_CHARS = 20_000;
const MAX_MCP_INPUT_ELEMENTS = 10_000;
const MAX_MCP_INPUT_DEPTH = 64;
const WEEK_MS = 7 * 86_400_000;
const ASSISTANT_MCP_PATH = "/assistant-mcp";
const ASSISTANT_MCP_ID = "dashboard-assistant-readonly";
const ASSISTANT_MCP_TOOLS = [
  "get_weekly_review",
  "list_events",
  "list_inbox",
  "list_reminders",
  "list_tasks",
  "read_email",
] as const;
const assistantMcpToken = randomBytes(32).toString("base64url");
const assistantMcpConfigs = new WeakSet<McpServerConfig>();
const LISTEN_RETRY_MS = 5_000;
let activeProjectId: string | null = null;
let externalMcpStartError: string | null = null;
let assistantMcpStatus: AssistantMcpStatus = {
  state: "unavailable",
  ok: false,
  toolCount: 0,
};
let assistantMcpCheck: Promise<AssistantMcpStatus> | null = null;

export interface AssistantMcpStatus {
  state: "unavailable" | "checking" | "ready" | "error";
  ok: boolean;
  toolCount: number;
}

const SOURCE_NAMES: Record<SourceId, string> = {
  tasks: "Google Tasks",
  reminders: "Apple Reminders",
  mail: "Gmail",
  calendar: "Calendar",
};

const date = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/)
  .describe("Date as YYYY-MM-DD");
const time = z
  .string()
  .regex(/^\d{2}:\d{2}$/)
  .describe("24-hour time as HH:mm");

type ToolResult = {
  content: { type: "text"; text: string }[];
  isError?: boolean;
};

function text(value: unknown): ToolResult {
  return {
    content: [
      {
        type: "text",
        text: typeof value === "string" ? value : JSON.stringify(value, null, 2),
      },
    ],
  };
}

function failure(message: string): ToolResult {
  return { ...text(message), isError: true };
}

class SourceUnavailable extends Error {}

async function ensureSource(source: SourceId): Promise<void> {
  const settings = await getSettings();
  if (!settings.sources[source].enabled) {
    throw new SourceUnavailable(`${SOURCE_NAMES[source]} is turned off in DayBoard settings.`);
  }
  if (source === "reminders") {
    const access = await getRemindersAccess();
    if (access !== "full-access") {
      throw new SourceUnavailable(
        "DayBoard doesn't have Reminders access. Grant it from the app's Settings.",
      );
    }
  }
}

/**
 * Google Calendar and Mac calendar events between two instants, as the app's calendar shows them.
 * Without `includeGoogle`, Google Calendar isn't read at all and only Mac calendar events return,
 * leaving out any that may hold Google data.
 */
async function calendarEventsBetween(
  start: Date,
  end: Date,
  includeGoogle: boolean,
): Promise<CalendarEventItem[]> {
  const [settings, google] = await Promise.all([getSettings(), getGoogleStatus()]);
  const visibility = settings.calendar.visibility;
  const result = await listCalendarEvents({
    start,
    end,
    visibility,
    googleEmail: google.email,
    googleConnected: google.connected,
    google: () =>
      includeGoogle
        ? listEventsBetweenWithCoverage(start, end, visibility, google.email)
        : Promise.resolve({ items: [], coverage: { complete: true, loaded: 0 } }),
    authReason: (error) => (error instanceof GoogleAuthError ? error.reason : null),
  });
  if (result.state === "ok") {
    const events = await markGoogleTaskEvents(result.items);
    return includeGoogle ? events : events.filter((event) => !isGoogleCalendarEvent(event));
  }
  const reason =
    result.state === "needs-setup" || result.state === "not-granted"
      ? result.state
      : "not-connected";
  throw new GoogleAuthError(reason, "No calendar is available.");
}

function notifyChanged(source: SourceId): void {
  const event: DataChangedEvent = { source };
  ipcMain.broadcast("data:changed", event);
}

async function agendaScopeForReminder(): Promise<string | null> {
  try {
    const { email, connected } = await getGoogleStatus();
    if (connected && !email) return null;
    return email
      ? `google:${createHash("sha256").update(email.trim().toLowerCase()).digest("hex").slice(0, 24)}`
      : "local";
  } catch (error) {
    logger.warn("mcp", "Could not determine agenda scope for reminder reconciliation", {
      errorType: error instanceof Error ? error.name : "Unknown",
    });
    return null;
  }
}

async function reconcileReminderAgendaState(
  scope: string | null,
  previousRef: string,
  updated: Awaited<ReturnType<typeof setReminderCompleted>>,
): Promise<boolean> {
  if (!scope) return false;
  const replacement = replacementAgendaKey(previousRef, updated);
  if (!replacement) return true;
  const result = await reconcileAgendaKeys(scope, [replacement]);
  if (result.changed) ipcMain.broadcast("agenda:changed", { scope, state: result.state });
  return true;
}

/** Runs a tool body for one source, turning setup/auth problems into readable tool errors. */
function run<A>(source: SourceId, body: (args: A) => Promise<ToolResult>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return await runAppOperation(async () => {
        await ensureSource(source);
        return body(args);
      });
    } catch (error) {
      if (error instanceof SourceUnavailable) return failure(error.message);
      if (error instanceof GoogleAuthError) {
        return failure(
          error.reason === "needs-setup"
            ? "Google isn't set up in DayBoard. Add the Google account in the app's Settings."
            : error.reason === "not-granted"
              ? "DayBoard wasn't given this Google permission. Sign in again in the app's Settings and allow it."
              : error.reason === "mail-not-connected"
                ? "Gmail isn't connected in DayBoard. Add a Gmail app password in the app's Settings."
                : "DayBoard's Google account isn't connected. Reconnect it in the app's Settings.",
        );
      }
      logger.error("mcp", `${source} tool failed`, error);
      return failure(error instanceof Error ? error.message : String(error));
    }
  };
}

const WRITES_OFF_MESSAGE =
  'Changes are turned off in DayBoard. Turn on "Allow changes" in Settings → MCP Servers.';

/**
 * Write tools re-check the switch per call, so turning changes off applies to open sessions.
 * Source writes are free under the AI-only Pro policy, so they need no license and never start
 * the AI trial.
 */
function runWrite<A>(source: SourceId, body: (args: A) => Promise<ToolResult>) {
  return run(source, (args: A) =>
    trackPendingWrite(async () => {
      if (!(await getSettings()).mcpServer.allowWrites) return failure(WRITES_OFF_MESSAGE);
      return body(args);
    }),
  );
}

/** Tools leave out the lists turned off in Settings → Sources, as the app's own views do. */
async function shown<T extends { listId?: string }>(
  source: "tasks" | "reminders",
  load: () => Promise<T[]>,
): Promise<T[]> {
  const [items, settings] = await Promise.all([load(), getSettings()]);
  return inShownLists(items, settings.lists[source]);
}

function capped<T>(items: T[], label: string) {
  return { total: items.length, [label]: items.slice(0, MAX_LIST) };
}

const GOOGLE_WITHHELD_FOR_PROVIDER =
  "Google Calendar and Google Tasks aren't shared with this AI provider. Only Mac calendars and Apple Reminders are available, without items that hold Google data, so a time that looks free may not be.";
const GOOGLE_WITHHELD_EXTERNAL =
  "Google Calendar isn't shared with outside AI tools, so only Mac calendars are included, without events that hold Google data. A time that looks free may not be.";
const NOTE_WITHHELD =
  "This note was saved from an Assistant chat that may include Google Calendar or Google Tasks data, which isn't shared with outside AI tools. The user can open it in DayBoard.";

/** Open or completed reminders to share, and a note about those that hold Google data. */
function shareableReminders(items: ReminderItem[], includeGoogle: boolean) {
  const shared = includeGoogle ? items : items.filter((item) => !item.googleData);
  const withheld = items.length - shared.length;
  return {
    shared,
    note: withheld
      ? {
          note: `${withheld} ${withheld === 1 ? "reminder with Google Tasks or Google Calendar data isn't" : "reminders with Google Tasks or Google Calendar data aren't"} shared with this AI tool.`,
        }
      : {},
  };
}

function registerReadOnlyTools(
  server: McpServer,
  scope: "assistant" | "external",
  includeGoogle = false,
): void {
  const withheld = scope === "assistant" ? GOOGLE_WITHHELD_FOR_PROVIDER : GOOGLE_WITHHELD_EXTERNAL;
  // The Assistant health check expects six tools, so list_tasks reports when access is withheld.
  if (scope === "assistant")
    server.registerTool(
      "list_tasks",
      {
        title: "List tasks",
        description: includeGoogle
          ? `List open Google Tasks in the task lists shown in DayBoard (up to ${MAX_LIST}), with list, due date, and notes.`
          : GOOGLE_WITHHELD_FOR_PROVIDER,
        inputSchema: {},
      },
      run("tasks", async () =>
        includeGoogle ? text(capped(await shown("tasks", listTasks), "tasks")) : text(withheld),
      ),
    );
  server.registerTool(
    "list_reminders",
    {
      title: "List reminders",
      description: `List open Apple Reminders in the lists shown in DayBoard (up to ${MAX_LIST}) with list, due date/time, and priority.${includeGoogle ? "" : " Reminders that hold Google Tasks or Google Calendar data aren't included."}`,
      inputSchema: {},
    },
    run("reminders", async () => {
      const { shared, note } = shareableReminders(
        await shown("reminders", listReminders),
        includeGoogle,
      );
      return text({ ...note, ...capped(shared, "reminders") });
    }),
  );
  server.registerTool(
    "list_inbox",
    {
      title: "List inbox",
      description:
        "List the newest Gmail inbox messages with sender, subject, snippet, and unread state.",
      inputSchema: {
        max: z
          .number()
          .int()
          .min(1)
          .max(MAX_LIST)
          .optional()
          .describe("Defaults to the app's inbox size"),
      },
    },
    run("mail", async ({ max }: { max?: number }) => {
      const limit = max ?? (await getSettings()).mail.maxMessages;
      return text({ messages: await listInbox(Math.min(limit, MAX_LIST)) });
    }),
  );

  server.registerTool(
    "read_email",
    {
      title: "Read email",
      description: "Get the plain-text body of a Gmail message. The id comes from list_inbox.",
      inputSchema: { id: z.string().min(1) },
    },
    run("mail", async ({ id }: { id: string }) => {
      const body = await getMessageBody(id);
      return text(
        body.length > MAX_BODY_CHARS ? `${body.slice(0, MAX_BODY_CHARS)}\n\n[truncated]` : body,
      );
    }),
  );
  server.registerTool(
    "list_events",
    {
      title: "List events",
      description: includeGoogle
        ? `List upcoming events from the Google and iCloud calendars shown in the app (up to ${MAX_LIST}).`
        : `List upcoming events from the Mac (iCloud and local) calendars shown in the app (up to ${MAX_LIST}). Google Calendar and events that hold Google data aren't included.`,
      inputSchema: {
        days_ahead: z
          .number()
          .int()
          .min(1)
          .max(60)
          .optional()
          .describe("Defaults to the app's calendar range"),
      },
    },
    run("calendar", async ({ days_ahead }: { days_ahead?: number }) => {
      const settings = await getSettings();
      const start = new Date();
      start.setHours(0, 0, 0, 0);
      const end = new Date(start);
      end.setDate(end.getDate() + (days_ahead ?? calendarRangeDays(settings.calendar.range)));
      const events = capped(await calendarEventsBetween(start, end, includeGoogle), "events");
      return text(includeGoogle ? events : { note: withheld, ...events });
    }),
  );
  server.registerTool(
    "get_weekly_review",
    {
      title: "Weekly review",
      description: includeGoogle
        ? `Everything finished in the past 7 days: completed tasks, completed reminders, and past events (up to ${MAX_LIST} each). Turned-off or disconnected sources are noted, and lists turned off in DayBoard are left out.`
        : `Everything finished in the past 7 days: completed Apple Reminders and past Mac calendar events (up to ${MAX_LIST} each). Google Tasks, Google Calendar, reminders and events that hold their data and lists turned off in DayBoard aren't included.`,
      inputSchema: {},
    },
    async () => {
      const since = new Date(Date.now() - WEEK_MS);
      const section = async <T>(source: SourceId, load: () => Promise<T[]>) => {
        const result = await run(source, async () => text(capped(await load(), "items")))({});
        return result.isError
          ? { unavailable: result.content[0]?.text }
          : JSON.parse(result.content[0]?.text ?? "{}");
      };
      const [tasks, reminders, events] = await Promise.all([
        includeGoogle
          ? section("tasks", () => shown("tasks", () => listCompletedTasks(since)))
          : Promise.resolve({ unavailable: withheld }),
        section(
          "reminders",
          async () =>
            shareableReminders(
              await shown("reminders", () => listCompletedReminders(since)),
              includeGoogle,
            ).shared,
        ),
        section("calendar", () => calendarEventsBetween(since, new Date(), includeGoogle)),
      ]);
      return text({
        since: since.toISOString(),
        ...(includeGoogle ? {} : { note: withheld }),
        completedTasks: tasks,
        completedReminders: reminders,
        events,
      });
    },
  );
}

// Protocol schemas also validate arrays, so bound the whole envelope before any SDK validation.
function hasBoundedMcpInput(input: unknown): boolean {
  const pending = [{ value: input, depth: 0 }];
  let elements = 0;
  while (pending.length) {
    const { value, depth } = pending.pop()!;
    if (depth > MAX_MCP_INPUT_DEPTH) return false;
    if (value === null || typeof value !== "object") continue;
    for (const key in value) {
      if (!Object.hasOwn(value, key)) continue;
      if (++elements > MAX_MCP_INPUT_ELEMENTS) return false;
      pending.push({
        value: (value as Record<string, unknown>)[key],
        depth: depth + 1,
      });
    }
  }
  return true;
}

function buildAssistantMcpServer(includeGoogle = false): McpServer {
  const server = logToolCalls(
    new McpServer(
      { name: "dayboard-assistant", version: "1.0.0" },
      { maxToolInputElements: MAX_MCP_INPUT_ELEMENTS },
    ),
    "Assistant",
  );
  registerReadOnlyTools(server, "assistant", includeGoogle);
  return server;
}

function buildMcpServer(allowWrites: boolean): McpServer {
  const server = logToolCalls(
    new McpServer(
      { name: "dayboard", version: "1.0.0" },
      { maxToolInputElements: MAX_MCP_INPUT_ELEMENTS },
    ),
    null,
  );
  registerReadOnlyTools(server, "external");
  registerAgentReadTools(server);
  if (!allowWrites) return server;

  server.registerTool(
    "create_reminder",
    {
      title: "Create reminder",
      description: "Add an Apple Reminder to the default list. due_time requires due_date.",
      inputSchema: {
        title: z.string().min(1),
        notes: z.string().optional(),
        due_date: date.optional(),
        due_time: time.optional(),
      },
    },
    runWrite(
      "reminders",
      async (args: { title: string; notes?: string; due_date?: string; due_time?: string }) => {
        if (args.due_time && !args.due_date) return failure("due_time needs a due_date.");
        await createReminder({
          title: args.title,
          notes: args.notes,
          dueDate: args.due_date,
          dueTime: args.due_time,
        });
        notifyChanged("reminders");
        return text(`Created reminder "${args.title}".`);
      },
    ),
  );

  server.registerTool(
    "complete_reminder",
    {
      title: "Complete reminder",
      description:
        "Mark an Apple Reminder done (or reopen it with completed=false). The ref comes from list_reminders.",
      inputSchema: {
        ref: z.string().min(1),
        completed: z.boolean().default(true),
      },
    },
    runWrite("reminders", async ({ ref, completed }: { ref: string; completed: boolean }) => {
      const scope = await agendaScopeForReminder();
      const updated = await setReminderCompleted(ref, completed);
      notifyChanged("reminders");
      try {
        const reconciled = await reconcileReminderAgendaState(scope, ref, updated);
        if (!reconciled) {
          return text(
            `${completed ? "Reminder marked done" : "Reminder reopened"}. DayBoard could not update its saved link because the account is not ready; refresh Agenda after reconnecting.`,
          );
        }
      } catch (error) {
        logger.warn("mcp", "Saved reminder link could not be reconciled", {
          errorType: error instanceof Error ? error.name : "Unknown",
        });
        return text(
          `${completed ? "Reminder marked done" : "Reminder reopened"}. DayBoard could not update its saved link yet; refresh Agenda to retry.`,
        );
      }
      return text(completed ? "Reminder marked done." : "Reminder reopened.");
    }),
  );

  server.registerTool(
    "draft_email_reply",
    {
      title: "Draft email reply",
      description:
        "Save a reply to a Gmail message as a draft in the same thread. Nothing is sent.",
      inputSchema: { id: z.string().min(1), body: z.string().min(1) },
    },
    runWrite("mail", async ({ id, body }: { id: string; body: string }) => {
      const { draftId } = await createReplyDraft(id, body);
      return text(`Saved reply draft ${draftId} in Gmail.`);
    }),
  );

  server.registerTool(
    "archive_email",
    {
      title: "Archive email",
      description: "Remove a Gmail message from the inbox (it stays in All Mail).",
      inputSchema: { id: z.string().min(1) },
    },
    runWrite("mail", async ({ id }: { id: string }) => {
      await modifyMessage(id, ["INBOX"]);
      notifyChanged("mail");
      return text("Message archived.");
    }),
  );

  server.registerTool(
    "mark_email_read",
    {
      title: "Mark email read",
      description: "Mark a Gmail message as read.",
      inputSchema: { id: z.string().min(1) },
    },
    runWrite("mail", async ({ id }: { id: string }) => {
      await modifyMessage(id, ["UNREAD"]);
      notifyChanged("mail");
      return text("Message marked read.");
    }),
  );

  server.registerTool(
    "create_event",
    {
      title: "Create event",
      description:
        "Add an event to the Mac (iCloud) calendar DayBoard adds new events to. Outside AI tools can't add Google Calendar events. Omit start_time for an all-day event.",
      inputSchema: {
        title: z.string().min(1),
        date,
        start_time: time.optional(),
        end_time: time.optional(),
        time_zone: z.string().optional().describe("IANA zone; defaults to this Mac's time zone"),
        notes: z.string().optional(),
      },
    },
    runWrite(
      "calendar",
      async (args: {
        title: string;
        date: string;
        start_time?: string;
        end_time?: string;
        time_zone?: string;
        notes?: string;
      }) => {
        const input = {
          title: args.title,
          date: args.date,
          startTime: args.start_time,
          endTime: args.end_time,
          timeZone: args.time_zone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
          notes: args.notes,
        };
        const [settings, google, access] = await Promise.all([
          getSettings(),
          getGoogleStatus(),
          getCalendarAccess(),
        ]);
        const destination = newEventDestination(
          settings.calendar.newEvents,
          google.connected,
          access,
        );
        // Outside AI tools never write to Google Calendar through DayBoard's Google sign-in.
        if (destination.kind === "google")
          return failure(
            'New events go to Google Calendar, which outside AI tools can\'t change through DayBoard. To let them add events, set "New events go to" to an iCloud calendar in DayBoard Settings → Sources.',
          );
        await createAppleEvent(input, destination.calendarId ?? undefined);
        notifyChanged("calendar");
        return text(`Created event "${args.title}" on ${args.date}.`);
      },
    ),
  );

  registerAgentWriteTools(server);
  return server;
}

/** Memory and notes live in DayBoard itself, so they need no source, only the app running. */
function local<A>(body: (args: A) => Promise<ToolResult>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      return await runAppOperation(() => body(args));
    } catch (error) {
      return failure(error instanceof Error ? error.message : String(error));
    }
  };
}

function localWrite<A>(body: (args: A) => Promise<ToolResult>) {
  return local(async (args: A) =>
    (await getSettings()).mcpServer.allowWrites ? body(args) : failure(WRITES_OFF_MESSAGE),
  );
}

function noteSummary(note: Note) {
  return {
    id: note.id,
    title: note.title,
    updated: new Date(note.updatedAt).toISOString(),
  };
}

function registerAgentReadTools(server: McpServer): void {
  server.registerTool(
    "list_memories",
    {
      title: "List memories",
      description: "List the preferences the user saved in DayBoard for agents to follow.",
      inputSchema: {},
    },
    local(async () =>
      text({
        memories: (await listMemories()).map(({ text, source }) => ({
          text,
          source,
        })),
      }),
    ),
  );
  server.registerTool(
    "list_notes",
    {
      title: "List notes",
      description: `List DayBoard notes (up to ${MAX_LIST}), newest edit first, with id and title.`,
      inputSchema: {},
    },
    local(async () => {
      const notes = await listNotes();
      const shared = notes.filter((note) => !noteHasGoogleData(note));
      const withheld = notes.length - shared.length;
      return text({
        ...(withheld
          ? {
              note: `${withheld} ${withheld === 1 ? "note" : "notes"} saved from Assistant chats may include Google Calendar or Google Tasks data, which isn't shared with outside AI tools.`,
            }
          : {}),
        ...capped(shared.map(noteSummary), "notes"),
      });
    }),
  );
  server.registerTool(
    "read_note",
    {
      title: "Read note",
      description: "Read a DayBoard note's full markdown. IDs come from list_notes.",
      inputSchema: { note_id: z.string().min(1) },
    },
    local(async ({ note_id }: { note_id: string }) => {
      const note = await getNote(note_id);
      if (note && noteHasGoogleData(note)) return failure(NOTE_WITHHELD);
      return note
        ? text({
            ...noteSummary(note),
            body: note.body.slice(0, MAX_BODY_CHARS),
          })
        : failure("Note not found. IDs come from list_notes.");
    }),
  );
}

function registerAgentWriteTools(server: McpServer): void {
  server.registerTool(
    "remember",
    {
      title: "Remember",
      description:
        "Save a short, lasting preference about the user (for example how they like replies written). DayBoard shows it in Settings, where the user can delete it.",
      inputSchema: { text: z.string().min(1).max(MAX_MEMORY_TEXT) },
    },
    localWrite(async ({ text: memory }: { text: string }) => {
      await addMemoryEntry(memory, "agent");
      return text("Saved to DayBoard memory.");
    }),
  );
  server.registerTool(
    "create_note",
    {
      title: "Create note",
      description:
        "Add a DayBoard note. The body is markdown; the title defaults to its first line.",
      inputSchema: { title: z.string().optional(), body: z.string().min(1) },
    },
    localWrite(async ({ title, body }: { title?: string; body: string }) => {
      const note = await putNote({ title: title ?? "", body });
      return text({ created: noteSummary(note) });
    }),
  );
  server.registerTool(
    "update_note",
    {
      title: "Update note",
      description:
        "Replace a DayBoard note's body, and its title if given. IDs come from list_notes.",
      inputSchema: {
        note_id: z.string().min(1),
        title: z.string().optional(),
        body: z.string(),
      },
    },
    localWrite(
      async ({ note_id, title, body }: { note_id: string; title?: string; body: string }) => {
        const current = await getNote(note_id);
        if (!current) return failure("Note not found. IDs come from list_notes.");
        if (noteHasGoogleData(current)) return failure(NOTE_WITHHELD);
        const note = await putNote({
          id: note_id,
          expectedUpdatedAt: current.updatedAt,
          title: title ?? current.title,
          body,
        });
        return text({ updated: noteSummary(note) });
      },
    ),
  );
}

/** Records each tool call on this server in the agent activity log (names and outcomes only). */
function logToolCalls(server: McpServer, client: string | null): McpServer {
  const register = server.registerTool.bind(server) as (
    name: string,
    config: unknown,
    handler: unknown,
  ) => unknown;
  server.registerTool = ((
    name: string,
    config: unknown,
    handler: (...args: unknown[]) => Promise<ToolResult>,
  ) =>
    register(name, config, async (...args: unknown[]) => {
      const startedAt = Date.now();
      const caller = client ?? server.server.getClientVersion()?.name ?? "MCP client";
      try {
        const result = await handler(...args);
        recordToolCall({
          tool: name,
          client: caller,
          ok: !result.isError,
          error: result.isError ? result.content[0]?.text : undefined,
          durationMs: Date.now() - startedAt,
        });
        return result;
      } catch (error) {
        recordToolCall({
          tool: name,
          client: caller,
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          durationMs: Date.now() - startedAt,
        });
        throw error;
      }
    })) as typeof server.registerTool;
  return server;
}

export function getAssistantMcpServerConfig(projectId: string): McpServerConfig {
  const config: McpServerConfig = {
    id: ASSISTANT_MCP_ID,
    name: "Dayboard",
    enabled: true,
    transport: "http",
    command: "",
    args: [],
    env: {},
    url: `http://127.0.0.1:${stableMcpPort(projectId)}${ASSISTANT_MCP_PATH}`,
    headers: { Authorization: `Bearer ${assistantMcpToken}` },
  };
  assistantMcpConfigs.add(config);
  return config;
}

/** Google reads stay in the app process and use the provider selected for this run. */
export async function createAssistantMcpTransport(
  config: McpServerConfig,
  provider: AIProvider,
): Promise<InMemoryTransport | null> {
  if (isDemoMode() || !assistantMcpConfigs.has(config) || !aiMayReceiveGoogleData(provider))
    return null;
  const [client, server] = InMemoryTransport.createLinkedPair();
  await buildAssistantMcpServer(true).connect(server);
  return client;
}

/** Address of the external-client endpoint, once the server is listening. */
export function getExternalMcpUrl(): string | null {
  if (isDemoMode()) return null;
  return activeProjectId ? `http://127.0.0.1:${stableMcpPort(activeProjectId)}/mcp` : null;
}

/** Why the endpoint isn't listening, when it tried and failed. */
export function getExternalMcpStartError(): string | null {
  return isDemoMode() ? null : externalMcpStartError;
}

export function getActiveAssistantMcpServerConfig(): McpServerConfig | null {
  if (isDemoMode()) return null;
  return activeProjectId ? getAssistantMcpServerConfig(activeProjectId) : null;
}

export function getAssistantMcpStatus(): AssistantMcpStatus {
  return assistantMcpStatus;
}

/** Verifies only MCP protocol setup and the read-only allowlist; it never reads user data. */
export async function checkAssistantMcpConnection(): Promise<AssistantMcpStatus> {
  if (isDemoMode()) return { state: "unavailable", ok: false, toolCount: 0 };
  if (assistantMcpCheck) return assistantMcpCheck;
  const config = getActiveAssistantMcpServerConfig();
  if (!config) return assistantMcpStatus;

  assistantMcpStatus = { state: "checking", ok: false, toolCount: 0 };
  assistantMcpCheck = (async () => {
    const client = new Client({
      name: "dashboard-self-check",
      version: "1.0.0",
    });
    const transport = new StreamableHTTPClientTransport(new URL(config.url), {
      requestInit: { headers: config.headers },
    });
    try {
      await client.connect(transport);
      const tools = (await client.listTools()).tools.map((tool) => tool.name).sort();
      const expected = [...ASSISTANT_MCP_TOOLS].sort();
      const ok =
        tools.length === expected.length && tools.every((tool, index) => tool === expected[index]);
      assistantMcpStatus = {
        state: ok ? "ready" : "error",
        ok,
        toolCount: tools.length,
      };
    } catch {
      assistantMcpStatus = { state: "error", ok: false, toolCount: 0 };
    } finally {
      await transport.terminateSession().catch(() => undefined);
      await client.close().catch(() => undefined);
      assistantMcpCheck = null;
    }
    return assistantMcpStatus;
  })();
  return assistantMcpCheck;
}

function isLoopbackHost(value: string): boolean {
  const host = value.trim().toLowerCase();
  return host === "localhost" || host === "127.0.0.1" || host === "[::1]";
}

function hasSafeLoopbackOrigin(value: string): boolean {
  try {
    return isLoopbackHost(new URL(value).hostname);
  } catch {
    return false;
  }
}

function hasSafeLoopbackRequest(request: {
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const host = request.headers.host;
  const origin = request.headers.origin;
  const hostValue = Array.isArray(host) ? host[0] : host;
  const originValue = Array.isArray(origin) ? origin[0] : origin;
  if (!hostValue || !isLoopbackHost(hostValue.replace(/:\d+$/, ""))) return false;
  return !originValue || hasSafeLoopbackOrigin(originValue);
}

function hasAssistantMcpAuthorization(request: {
  headers: Record<string, string | string[] | undefined>;
}): boolean {
  const authorization = request.headers.authorization;
  const value = Array.isArray(authorization) ? authorization[0] : authorization;
  const expected = Buffer.from(`Bearer ${assistantMcpToken}`);
  const supplied = Buffer.from(value ?? "");
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

type RequestHeaders = {
  headers: Record<string, string | string[] | undefined>;
};

type McpRoute = {
  buildServer: () => Promise<McpServer>;
  /** Returns an HTTP rejection, or null when the request may proceed. Runs on every request. */
  authorize: (request: RequestHeaders) => Promise<{ status: number; message: string } | null>;
  transports: Map<string, StreamableHTTPServerTransport>;
};

function authorizationHeader(request: RequestHeaders): string | undefined {
  const value = request.headers.authorization;
  return Array.isArray(value) ? value[0] : value;
}

async function authorizeExternalClient(request: RequestHeaders) {
  if (isDemoMode()) {
    return {
      status: 403,
      message: "MCP access is unavailable in DayBoard demo mode.",
    };
  }
  if (!(await getSettings()).mcpServer.enabled) {
    // 503, not 403: the key may be fine, so clients shouldn't report it as rejected.
    return {
      status: 503,
      message: "DayBoard's MCP server is turned off. Turn it on in Settings → MCP Servers.",
    };
  }
  return (await isValidMcpBearer(authorizationHeader(request)))
    ? null
    : { status: 401, message: "Unauthorized" };
}

export function createMcpHttpServer() {
  const routes = new Map<string, McpRoute>([
    [
      "/mcp",
      {
        buildServer: async () => buildMcpServer((await getSettings()).mcpServer.allowWrites),
        authorize: authorizeExternalClient,
        transports: new Map(),
      },
    ],
    [
      ASSISTANT_MCP_PATH,
      {
        buildServer: async () => buildAssistantMcpServer(),
        authorize: async (request) => {
          if (isDemoMode())
            return {
              status: 403,
              message: "MCP access is unavailable in DayBoard demo mode.",
            };
          return hasAssistantMcpAuthorization(request)
            ? null
            : { status: 401, message: "Unauthorized" };
        },
        transports: new Map(),
      },
    ],
  ]);

  return createServer(async (request, response) => {
    try {
      const { pathname } = new URL(request.url ?? "", "http://127.0.0.1");
      const route = routes.get(pathname);
      if (!route) {
        response.writeHead(404).end();
        return;
      }
      if (!hasSafeLoopbackRequest(request)) {
        response.writeHead(403).end("Loopback requests only");
        return;
      }
      const rejection = await route.authorize(request);
      if (rejection) {
        response
          .writeHead(
            rejection.status,
            rejection.status === 401 ? { "WWW-Authenticate": "Bearer" } : {},
          )
          .end(rejection.message);
        return;
      }

      const sessionHeader = request.headers["mcp-session-id"];
      const sessionId = Array.isArray(sessionHeader) ? sessionHeader[0] : sessionHeader;
      let transport = sessionId ? route.transports.get(sessionId) : undefined;

      if (request.method === "POST") {
        const chunks: Buffer[] = [];
        let bytes = 0;
        for await (const chunk of request) {
          bytes += Buffer.byteLength(chunk);
          if (bytes > 1024 * 1024) {
            response.writeHead(413).end("MCP request too large");
            return;
          }
          chunks.push(chunk);
        }
        const parsedBody: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
        if (!hasBoundedMcpInput(parsedBody)) {
          response.writeHead(413).end("MCP request too complex");
          return;
        }

        if (!transport && isInitializeRequest(parsedBody)) {
          const newTransport: StreamableHTTPServerTransport = new StreamableHTTPServerTransport({
            sessionIdGenerator: () => randomUUID(),
            onsessioninitialized: (newSessionId: string): void => {
              route.transports.set(newSessionId, newTransport);
            },
          });
          newTransport.onclose = () => {
            if (newTransport.sessionId) route.transports.delete(newTransport.sessionId);
          };
          await (await route.buildServer()).connect(newTransport);
          transport = newTransport;
        }
        if (!transport) {
          response.writeHead(400).end("Unknown or missing MCP session");
          return;
        }
        await transport.handleRequest(request, response, parsedBody);
        return;
      }

      if (request.method === "GET" || request.method === "DELETE") {
        if (!transport) {
          response.writeHead(400).end("Unknown or missing MCP session");
          return;
        }
        await transport.handleRequest(request, response);
        return;
      }

      response.writeHead(405, { Allow: "GET, POST, DELETE" }).end();
    } catch (error) {
      logger.error("mcp", "MCP request failed", {
        errorType: error instanceof Error ? error.name : "Unknown",
      });
      if (!response.headersSent) response.writeHead(500).end();
    }
  });
}

export function startMcpHttpServer(projectId: string, retryMs = LISTEN_RETRY_MS): Server | null {
  if (isDemoMode()) {
    logger.info("mcp", "MCP server disabled in demo mode");
    return null;
  }
  const port = stableMcpPort(projectId);
  const httpServer = createMcpHttpServer();
  let retry: NodeJS.Timeout | undefined;
  const listen = () => httpServer.listen(port, "127.0.0.1");

  httpServer.on("error", (error: NodeJS.ErrnoException) => {
    if (httpServer.listening) {
      logger.warn("mcp", "MCP HTTP server error", { error: String(error) });
      return;
    }
    // Another app (often another copy of DayBoard) holds the port: keep trying until it's free.
    const inUse = error.code === "EADDRINUSE";
    const message = inUse
      ? `Port ${port} is in use, probably by another copy of DayBoard. Quit it and DayBoard's MCP server starts on its own.`
      : `DayBoard's MCP server couldn't start on port ${port}.`;
    if (message !== externalMcpStartError) {
      logger.warn("mcp", "MCP HTTP server failed to start", { port, error: String(error) });
    }
    externalMcpStartError = message;
    if (inUse) retry = setTimeout(listen, retryMs).unref();
  });
  httpServer.on("close", () => clearTimeout(retry));
  httpServer.on("listening", () => {
    activeProjectId = projectId;
    externalMcpStartError = null;
    logger.info("mcp", "MCP server listening", {
      url: `http://127.0.0.1:${port}/mcp`,
      assistantUrl: `http://127.0.0.1:${port}${ASSISTANT_MCP_PATH}`,
    });
    void checkAssistantMcpConnection().then(({ ok, toolCount }) => {
      logger.info("mcp", "Assistant MCP self-check", { ok, toolCount });
    });
  });
  listen();
  return httpServer;
}
