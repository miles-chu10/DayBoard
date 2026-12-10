import type { CalendarEventItem } from "@main/shared-types";

/** Apple notes are plain text; Google descriptions are HTML. */
export function calendarDescriptionText({
  provider,
  description,
}: Pick<CalendarEventItem, "provider" | "description">): string {
  if (!description) return "";
  if (provider === "apple") return description;

  const withBreaks = description.replace(/<br\s*\/?>/gi, "\n").replace(/<\/(p|div|li)>/gi, "\n");
  // Read from globalThis so this module also type-checks where there is no DOM (unit tests).
  const Parser = (
    globalThis as {
      DOMParser?: new () => {
        parseFromString(text: string, type: string): { body: { textContent: string | null } };
      };
    }
  ).DOMParser;
  if (Parser) {
    const text = new Parser().parseFromString(withBreaks, "text/html").body.textContent ?? "";
    return text.replace(/\n{3,}/g, "\n\n").trim();
  }
  return withBreaks
    .replace(/<[^>]+>/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
