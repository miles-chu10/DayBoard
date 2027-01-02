import { useQuery, useQueryClient } from "@tanstack/react-query";
import { TriangleAlert } from "lucide-react";
import { Button, Text } from "@renderer/ui";

import { invoke } from "../lib/ipc";

const KEY = ["settings-recovery"];

/** Says that a damaged settings file was replaced, and where the old one is, until dismissed. */
export function SettingsRecoveryNotice() {
  const queryClient = useQueryClient();
  const recovered = useQuery({
    queryKey: KEY,
    queryFn: () => invoke<boolean>("settings:recovery"),
    staleTime: Infinity,
  }).data;
  if (!recovered) return null;
  return (
    <div
      role="status"
      className="flex min-h-8 shrink-0 items-center gap-2 border-b border-separator bg-well px-4 py-1"
    >
      <TriangleAlert className="size-3.5 shrink-0 text-support-orange" aria-hidden />
      <Text variant="small" color="secondary" className="min-w-0">
        Your settings file was damaged, so DayBoard went back to its default settings. The old file
        was kept.
      </Text>
      <div className="ml-auto flex shrink-0 gap-2">
        <Button
          size="small"
          onClick={() => void invoke("settings:showRecovery").catch(() => undefined)}
        >
          Show Old File
        </Button>
        <Button
          size="small"
          onClick={() => {
            queryClient.setQueryData(KEY, false);
            void invoke("settings:dismissRecovery").catch(() => undefined);
          }}
        >
          Dismiss
        </Button>
      </div>
    </div>
  );
}
