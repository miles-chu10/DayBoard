import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  FOUND_VIA_CHOICES,
  FOUND_VIA_DETAIL_MAX,
  type FoundViaChoice,
  type FoundViaStatus,
} from "@shared/found-via";

import { Button, Input, Text, toast } from "../ui";
import { invoke, openExternal } from "../lib/ipc";

const PRIVACY_URL = "https://getdayboard.com/privacy.html#found-via";
const queryKey = ["found-via"] as const;

/**
 * Home's one-time "How did you find DayBoard?" question. Shown once, from the day after an
 * official release first runs with it. Nothing is sent unless the person presses Send, and
 * "Not now" ends it for good.
 */
export function FoundViaCard() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey,
    queryFn: () => invoke<FoundViaStatus>("foundVia:status"),
    staleTime: Infinity,
  });
  const [choice, setChoice] = useState<FoundViaChoice | null>(null);
  const [detail, setDetail] = useState("");
  const [sending, setSending] = useState(false);
  if (!status.data?.show) return null;

  const hide = () => queryClient.setQueryData<FoundViaStatus>(queryKey, { show: false });
  const send = async () => {
    if (!choice || sending) return;
    setSending(true);
    try {
      if (await invoke<boolean>("foundVia:submit", { choice, detail })) {
        hide();
        toast.success("Thanks for telling us");
      } else toast.error("Couldn’t send your answer", { description: "Try again in a moment." });
    } catch {
      toast.error("Couldn’t send your answer", { description: "Try again in a moment." });
    } finally {
      setSending(false);
    }
  };

  return (
    <section
      aria-label="How did you find DayBoard?"
      className="flex flex-col gap-2.5 rounded-lg bg-control px-3 py-2.5 text-small"
      data-testid="found-via-card"
    >
      <div>
        <Text as="span" className="font-semibold">
          How did you find DayBoard?
        </Text>{" "}
        <Text as="span" color="secondary">
          One quick question, asked once. Only your answer is sent, with nothing that identifies
          you.
        </Text>
      </div>
      <div
        role="radiogroup"
        aria-label="Where you found DayBoard"
        className="flex flex-wrap gap-1.5"
      >
        {FOUND_VIA_CHOICES.map((option) => (
          <Button
            key={option.value}
            size="small"
            role="radio"
            aria-checked={choice === option.value}
            variant={choice === option.value ? "accent" : "muted"}
            onClick={() => setChoice(option.value)}
          >
            {option.label}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          size="small"
          className="min-w-48 flex-1"
          value={detail}
          maxLength={FOUND_VIA_DETAIL_MAX}
          onChange={(event) => setDetail(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") void send();
          }}
          placeholder="Which one? The video, search term or post (optional)"
          aria-label="Which one? (optional)"
        />
        <Button size="small" variant="transparent" onClick={() => void openExternal(PRIVACY_URL)}>
          What’s sent
        </Button>
        <Button
          size="small"
          variant="transparent"
          onClick={() => {
            hide();
            void invoke("foundVia:dismiss").catch(() => undefined);
          }}
        >
          Not now
        </Button>
        <Button
          size="small"
          variant="accent"
          disabled={!choice || sending}
          onClick={() => void send()}
        >
          Send
        </Button>
      </div>
    </section>
  );
}
