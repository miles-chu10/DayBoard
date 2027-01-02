import type { AssistantMessage } from "@shared/assistant-history";

/**
 * An Assistant chat as a markdown note: each turn under who said it, empty and failed turns left
 * out. `googleData` keeps the note from outside AI tools unless every turn was free of Google data.
 */
export function chatAsNote(
  title: string,
  messages: Pick<AssistantMessage, "role" | "content" | "googleFree">[],
  savedAt: Date,
): { title: string; body: string; googleData: boolean } {
  const kept = messages.filter((message) => message.content.trim());
  const turns = kept.map(
    (message) => `**${message.role === "user" ? "You" : "Assistant"}:** ${message.content.trim()}`,
  );
  const heading = title.trim() || "Assistant chat";
  const date = savedAt.toLocaleDateString([], {
    month: "long",
    day: "numeric",
    year: "numeric",
  });
  return {
    title: heading,
    body: [`# ${heading}`, `_Saved from the Assistant on ${date}._`, ...turns].join("\n\n"),
    googleData: kept.some((message) => !message.googleFree),
  };
}
