import type { ReactNode } from "react";
import { Mail } from "lucide-react";
import { Text } from "@renderer/ui";
import { cn } from "@renderer/ui/utils";
import type { SourceId } from "@main/shared-types";

import { usesOtherMail } from "../lib/mail-account";
import { useAccounts } from "../lib/queries";
import { COLOR_CLASS, SOURCE_META, useSourceColor, useSourceLabel } from "../lib/sources";

export function SourceDot({
  source,
  hollow,
  className,
}: {
  source: SourceId;
  hollow?: boolean;
  className?: string;
}) {
  const color = COLOR_CLASS[useSourceColor(source)];
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2 shrink-0 rounded-full",
        hollow ? cn("border-[1.5px]", color.border) : color.bg,
        className,
      )}
    />
  );
}

/** Small “● Source · detail” line used under row titles in mixed-source lists. */
export function SourceLabel({ source, detail }: { source: SourceId; detail?: string | null }) {
  const label = useSourceLabel()(source);
  return (
    <span className="flex items-center gap-1.5 min-w-0">
      <SourceDot source={source} />
      <Text variant="small" color="tertiary" truncate>
        {[label, detail].filter(Boolean).join(" · ")}
      </Text>
    </span>
  );
}

/** Section or toolbar title prefixed with the source's color dot. */
export function SourceHeading({ source, children }: { source: SourceId; children?: ReactNode }) {
  const label = useSourceLabel()(source);
  return (
    <span className="flex items-center gap-2 min-w-0">
      <SourceDot source={source} className="size-2.5" />
      <span className="truncate">{children ?? label}</span>
    </span>
  );
}

/** The source's logo, or a plain envelope for mail that isn't Gmail. */
export function SourceLogo({ source, className }: { source: SourceId; className?: string }) {
  const otherMail = usesOtherMail(useAccounts().data);
  if (source === "mail" && otherMail) return <Mail className={className} />;
  const Icon = SOURCE_META[source].icon;
  return <Icon className={className} />;
}

/** The source's logo, tinted with its color. */
export function SourceIcon({ source, className }: { source: SourceId; className?: string }) {
  const color = COLOR_CLASS[useSourceColor(source)];
  return <SourceLogo source={source} className={cn("size-3.5 shrink-0", color.text, className)} />;
}
