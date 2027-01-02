import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import {
  Button,
  Callout,
  CollapsibleChevron,
  CollapsibleContent,
  CollapsibleRoot,
  CollapsibleTrigger,
  Text,
} from "@renderer/ui";
import type { SourceId, SourceResult } from "@main/shared-types";

import { formatTimeOfDay } from "../lib/dates";
import { openSettings } from "../lib/ipc";
import { usesOtherMail } from "../lib/mail-account";
import { useAccountsForHealth } from "../lib/queries";
import { sourceHealth } from "../lib/source-health";
import { useSourceLabel } from "../lib/sources";
import { sourceStatusShort } from "./source-gate";
import { SourceIcon } from "./source-dot";

const plural = (count: number) => `${count} source${count === 1 ? "" : "s"}`;

/** The source filters with each source's sync status beside them; the details open below. */
export function AgendaSourceStatus({
  sources,
  refreshMinutes,
  children,
}: {
  sources: { source: SourceId; query: UseQueryResult<SourceResult<unknown>> }[];
  refreshMinutes: number;
  children: ReactNode;
}) {
  const accounts = useAccountsForHealth();
  const sourceLabel = useSourceLabel();
  const states = sources.map(({ query }) => sourceHealth(query, accounts));
  const problems = states.filter((state) => state === "problem").length;
  const unconnected = states.filter((state) => state === "not-connected").length;
  return (
    <CollapsibleRoot>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {children}
        <CollapsibleTrigger variant="section" aria-label="Source sync status" className="ml-auto">
          <CollapsibleChevron />
          {problems
            ? `${plural(problems)} ${problems === 1 ? "needs" : "need"} attention`
            : sources.some(({ query }) => query.isFetching)
              ? "Refreshing sources…"
              : unconnected
                ? `${plural(unconnected)} not connected`
                : "Source status"}
        </CollapsibleTrigger>
      </div>
      <CollapsibleContent>
        <div className="flex flex-col gap-2 pt-2">
          {sources.map(({ source, query }, index) => {
            const data = query.data;
            const ok = data?.state === "ok" ? data : null;
            const problem = states[index] === "problem";
            return (
              <div key={source} className="flex flex-wrap items-center gap-2 px-1">
                <SourceIcon source={source} />
                <Text variant="small">{sourceLabel(source)}</Text>
                <Text variant="small" color={problem ? "orange" : "secondary"}>
                  {query.isPending
                    ? "Loading…"
                    : query.isError
                      ? "Unavailable"
                      : ok
                        ? `${ok.items.length} loaded${ok.coverage?.complete === false ? " · partial" : ""}${ok.refreshError ? " · refresh failed; showing saved results" : ok.savedCopy ? " · saved from last session" : ""}${ok.refreshedAt ? ` · updated ${formatTimeOfDay(ok.refreshedAt)}` : ""}`
                        : sourceStatusShort(data, usesOtherMail(accounts ?? undefined))}
                </Text>
                {problem && (query.isError || ok) ? (
                  <Button
                    size="small"
                    onClick={() => void query.refetch()}
                    disabled={query.isFetching}
                  >
                    Retry
                  </Button>
                ) : !ok && !query.isPending ? (
                  <Button size="small" onClick={() => void openSettings()}>
                    Settings
                  </Button>
                ) : null}
              </div>
            );
          })}
          <Text variant="small" color="tertiary">
            {refreshMinutes
              ? `Checks every ${refreshMinutes} minutes while active.`
              : "Automatic refresh is off."}{" "}
            Refresh is also available in the toolbar.
          </Text>
        </div>
      </CollapsibleContent>
      {problems ? (
        <Callout color="orange" className="mt-2">
          Some sources are unavailable or incomplete. Available items remain visible.
        </Callout>
      ) : null}
    </CollapsibleRoot>
  );
}
