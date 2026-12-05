import { useMutation, useQueryClient } from "@tanstack/react-query";
import { toast } from "@renderer/ui";
import type { EmailTaskTarget } from "@main/shared-types";

import { errorMessage, invoke } from "./ipc";
import { queryKeys } from "./queries";
import { useSettings } from "./settings";

export const EMAIL_TASK_TARGET_LABEL: Record<EmailTaskTarget, string> = {
  tasks: "Google Tasks",
  reminders: "Apple Reminders",
};

/** Adds a task made from an email to the list chosen in Settings → Sources. */
export function useAddEmailTask(onAdded?: (title: string) => void) {
  const queryClient = useQueryClient();
  const target: EmailTaskTarget = useSettings().data?.mail.tasksTo ?? "tasks";
  return useMutation({
    mutationFn: async ({ title, notes }: { title: string; notes: string }) => {
      if (target === "reminders") await invoke("reminders:create", { title, notes });
      else await invoke("tasks:create", { title, notes });
    },
    onSuccess: (_data, { title }) => {
      void queryClient.invalidateQueries({
        queryKey: target === "reminders" ? queryKeys.reminders : queryKeys.tasks,
      });
      toast.success(`Added “${title}” to ${EMAIL_TASK_TARGET_LABEL[target]}`);
      onAdded?.(title);
    },
    onError: (error) => toast.error(`Couldn't add task: ${errorMessage(error)}`),
  });
}
