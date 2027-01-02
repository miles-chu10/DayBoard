import { useEffect } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button, Field, FieldSet, Status, Switch, toast } from "@renderer/ui";
import { cn } from "@renderer/ui/utils";
import type { EmailTaskTarget, ListSyncStatus, SourceColor } from "@main/shared-types";
import { isGoogleBusy } from "../../shared/google-errors";

import { SourceHeading } from "../components/source-dot";
import { formatTimeOfDay } from "../lib/dates";
import { isRendererDemoMode } from "../lib/demo";
import { EMAIL_TASK_TARGET_LABEL } from "../lib/email-task";
import { errorMessage, invoke } from "../lib/ipc";
import { useAccounts, useCalendars, useConnectGoogle, useItemLists } from "../lib/queries";
import { useSettingsEditor } from "../lib/settings";
import { COLOR_OPTIONS, SOURCE_IDS, useSourceLabel } from "../lib/sources";
import {
  GmailSettings,
  GoogleSettings,
  OtherMailSettings,
  RemindersSettings,
} from "./account-settings";
import { MacCalendarSettings } from "./mac-calendar-settings";
import { SettingSelect } from "./setting-select";

function CalendarsSettings() {
  const { settings, edit } = useSettingsEditor();
  const calendars = useCalendars(true);
  const connect = useConnectGoogle();

  return (
    <FieldSet
      title="Google Calendars"
      id="settings-search-calendars"
      tabIndex={-1}
      description="Choose which of your calendars appear on the dashboard."
    >
      {calendars.isPending || !settings ? (
        <Field label="Calendars">
          <Status variant="loading">Loading…</Status>
        </Field>
      ) : calendars.isError ? (
        <Field
          label="Calendars"
          description={
            isGoogleBusy(calendars.error)
              ? "Google is busy right now. Your calendars are still connected. Try again in a minute."
              : "Couldn't load your calendar list."
          }
        >
          <Button size="small" onClick={() => void calendars.refetch()}>
            Retry
          </Button>
        </Field>
      ) : calendars.data.limited ? (
        <Field
          label="Primary calendar only"
          description="Reconnect Google to grant access to your calendar list and choose other calendars."
        >
          <Button size="small" onClick={() => connect.mutate()} disabled={connect.isPending}>
            {connect.isPending ? "Waiting for Browser…" : "Reconnect"}
          </Button>
        </Field>
      ) : (
        calendars.data.calendars.map((calendar) => (
          <Field
            key={calendar.id}
            label={
              <span className="flex items-center gap-2 min-w-0">
                <span
                  aria-hidden="true"
                  className={cn(
                    "inline-block size-2.5 shrink-0 rounded-full",
                    !calendar.color && "bg-control",
                  )}
                  style={calendar.color ? { backgroundColor: calendar.color } : undefined}
                />
                <span className="truncate">{calendar.name}</span>
              </span>
            }
            description={calendar.primary ? "Primary calendar" : undefined}
          >
            <Switch
              checked={settings.calendar.visibility[calendar.id] ?? calendar.defaultVisible}
              onCheckedChange={(checked) =>
                edit((draft) => {
                  draft.calendar.visibility[calendar.id] = checked;
                })
              }
              aria-label={`Show ${calendar.name}`}
            />
          </Field>
        ))
      )}
    </FieldSet>
  );
}

function ListsSettings({ source }: { source: "tasks" | "reminders" }) {
  const { settings, edit } = useSettingsEditor();
  const lists = useItemLists(source, true);
  const label = source === "tasks" ? "Google Tasks Lists" : "Apple Reminders Lists";

  return (
    <FieldSet title={label} description="Choose which of your lists appear on the dashboard.">
      {lists.isPending || !settings ? (
        <Field label="Lists">
          <Status variant="loading">Loading…</Status>
        </Field>
      ) : lists.isError ? (
        <Field label="Lists" description="Couldn't load your lists.">
          <Button size="small" onClick={() => void lists.refetch()}>
            Retry
          </Button>
        </Field>
      ) : lists.data.length === 0 ? (
        <Field label="Lists" description="No lists found." />
      ) : (
        lists.data.map((list) => (
          <Field
            key={list.id}
            label={
              <span className="flex items-center gap-2 min-w-0">
                {list.color ? (
                  <span
                    aria-hidden="true"
                    className="inline-block size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: list.color }}
                  />
                ) : null}
                <span className="truncate">{list.title}</span>
              </span>
            }
          >
            <Switch
              checked={settings.lists[source][list.id] ?? true}
              onCheckedChange={(checked) =>
                edit((draft) => {
                  draft.lists[source][list.id] = checked;
                })
              }
              aria-label={`Show ${list.title}`}
            />
          </Field>
        ))
      )}
    </FieldSet>
  );
}

const LIST_SYNC_STATUS = ["list-sync-status"];

function useListSyncStatus() {
  const queryClient = useQueryClient();
  useEffect(
    () =>
      window.dayboard.ipc.onNotification("listSync:changed", (params) => {
        if (params) queryClient.setQueryData(LIST_SYNC_STATUS, params as ListSyncStatus);
      }),
    [queryClient],
  );
  return useQuery({
    queryKey: LIST_SYNC_STATUS,
    queryFn: () => invoke<ListSyncStatus>("listSync:status"),
  });
}

function listSyncSummary(status: ListSyncStatus | undefined): string {
  if (!status || status.state === "off") return "";
  if (status.message) return status.message;
  const pairs = `${status.pairs} ${status.pairs === 1 ? "item" : "items"} in sync`;
  return status.lastRunAt ? `${pairs}. Last synced at ${formatTimeOfDay(status.lastRunAt)}.` : "";
}

function ListSyncSettings() {
  const { settings, edit } = useSettingsEditor();
  const taskLists = useItemLists("tasks", true);
  const reminderLists = useItemLists("reminders", true);
  const status = useListSyncStatus();
  const queryClient = useQueryClient();
  const runNow = useMutation({
    mutationFn: () => invoke<ListSyncStatus>("listSync:runNow"),
    onSuccess: (next) => queryClient.setQueryData(LIST_SYNC_STATUS, next),
    onError: (error) => toast.error(`Couldn't sync: ${errorMessage(error)}`),
  });
  const config = settings?.listSync;
  const demo = isRendererDemoMode();
  const choose = (lists: { id: string; title: string }[] | undefined) => [
    { value: "", label: "Choose a list" },
    ...(lists ?? []).map((list) => ({ value: list.id, label: list.title })),
  ];

  return (
    <FieldSet
      title="Sync Reminders and Google Tasks"
      id="settings-search-list-sync"
      tabIndex={-1}
      description="Keep one Reminders list and one Google Tasks list the same. New items copy across, and finishing, renaming or redating an item changes it on both sides. Deleting an item never deletes its copy. Recurring reminders stay in Reminders."
    >
      {!config ? (
        <Field label="Sync">
          <Status variant="loading">Loading…</Status>
        </Field>
      ) : (
        <>
          <Field
            label="Sync these lists"
            description={
              demo
                ? "Sync is off in demo mode, so the sample lists never reach your real accounts."
                : listSyncSummary(status.data)
            }
          >
            <Switch
              checked={config.enabled && !demo}
              disabled={demo}
              onCheckedChange={(checked) =>
                edit((draft) => {
                  draft.listSync.enabled = checked;
                })
              }
              aria-label="Sync Reminders and Google Tasks"
            />
          </Field>
          <Field label="Reminders list">
            <SettingSelect
              label="Reminders list to sync"
              value={config.reminderListId}
              options={choose(reminderLists.data)}
              disabled={reminderLists.isPending}
              onChange={(value) =>
                edit((draft) => {
                  // Pause sync so no run copies into a half-changed pair of lists.
                  if (draft.listSync.reminderListId !== value) draft.listSync.enabled = false;
                  draft.listSync.reminderListId = value;
                })
              }
            />
          </Field>
          <Field label="Google Tasks list">
            <SettingSelect
              label="Google Tasks list to sync"
              value={config.taskListId}
              options={choose(taskLists.data)}
              disabled={taskLists.isPending}
              onChange={(value) =>
                edit((draft) => {
                  // Pause sync so no run copies into a half-changed pair of lists.
                  if (draft.listSync.taskListId !== value) draft.listSync.enabled = false;
                  draft.listSync.taskListId = value;
                })
              }
            />
          </Field>
          {config.enabled && !demo ? (
            <Field
              label="Sync now"
              description="Sync also runs every few minutes while DayBoard is open."
            >
              <Button size="small" disabled={runNow.isPending} onClick={() => runNow.mutate()}>
                {runNow.isPending ? "Syncing…" : "Sync Now"}
              </Button>
            </Field>
          ) : null}
        </>
      )}
    </FieldSet>
  );
}

export function SourcesTab() {
  const { settings, edit } = useSettingsEditor();
  const accounts = useAccounts();
  const sourceLabel = useSourceLabel();

  return (
    <>
      <FieldSet
        title="DayBoard Sources"
        id="settings-search-sources"
        tabIndex={-1}
        description="Choose what appears on your dashboard and the color that marks it everywhere."
      >
        {settings ? (
          SOURCE_IDS.map((id) => (
            <Field key={id} label={<SourceHeading source={id} />}>
              <div className="flex items-center gap-3">
                <SettingSelect
                  label={`${sourceLabel(id)} color`}
                  value={settings.sources[id].color}
                  options={COLOR_OPTIONS}
                  onChange={(value) =>
                    edit((draft) => {
                      draft.sources[id].color = value as SourceColor;
                    })
                  }
                />
                <Switch
                  checked={settings.sources[id].enabled}
                  onCheckedChange={(checked) =>
                    edit((draft) => {
                      draft.sources[id].enabled = checked;
                    })
                  }
                  aria-label={`Show ${sourceLabel(id)}`}
                />
              </div>
            </Field>
          ))
        ) : (
          <Field label="Sources">
            <Status variant="loading">Loading…</Status>
          </Field>
        )}
        {settings ? (
          <Field
            label="Tasks from email go to"
            description="Where suggested tasks and Add task from an email are saved."
          >
            <SettingSelect
              label="Tasks from email go to"
              value={settings.mail.tasksTo}
              options={(["tasks", "reminders"] as const).map((value) => ({
                value,
                label: EMAIL_TASK_TARGET_LABEL[value],
              }))}
              onChange={(value) =>
                edit((draft) => {
                  draft.mail.tasksTo = value as EmailTaskTarget;
                })
              }
            />
          </Field>
        ) : null}
      </FieldSet>

      <GoogleSettings status={accounts.data?.google} />
      {accounts.data?.google.connected ? (
        <GmailSettings
          status={accounts.data.gmail}
          waiting={Boolean(accounts.data.otherMail?.email)}
        />
      ) : null}
      {accounts.data ? <OtherMailSettings accounts={accounts.data} /> : null}
      {accounts.data?.google.connected ? <CalendarsSettings /> : null}
      <MacCalendarSettings
        access={accounts.data?.calendar}
        googleConnected={accounts.data?.google.connected ?? false}
      />
      {accounts.data?.google.connected ? <ListsSettings source="tasks" /> : null}
      <RemindersSettings access={accounts.data?.reminders} />
      {accounts.data?.reminders === "full-access" ? <ListsSettings source="reminders" /> : null}
      {accounts.data?.google.connected && accounts.data.reminders === "full-access" ? (
        <ListSyncSettings />
      ) : null}
    </>
  );
}
