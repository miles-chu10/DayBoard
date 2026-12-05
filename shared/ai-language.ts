/** Languages the AI can be told to write in (Settings → AI → Reply language). "" = no instruction. */
export const AI_LANGUAGES = [
  { id: "en", label: "English", name: "English" },
  { id: "nl", label: "Nederlands", name: "Dutch" },
  { id: "de", label: "Deutsch", name: "German" },
  { id: "fr", label: "Français", name: "French" },
  { id: "es", label: "Español", name: "Spanish" },
  { id: "it", label: "Italiano", name: "Italian" },
  { id: "pt", label: "Português", name: "Portuguese" },
  { id: "sv", label: "Svenska", name: "Swedish" },
  { id: "da", label: "Dansk", name: "Danish" },
  { id: "nb", label: "Norsk", name: "Norwegian" },
  { id: "fi", label: "Suomi", name: "Finnish" },
  { id: "pl", label: "Polski", name: "Polish" },
  { id: "tr", label: "Türkçe", name: "Turkish" },
  { id: "ja", label: "日本語", name: "Japanese" },
  { id: "ko", label: "한국어", name: "Korean" },
  { id: "zh-Hans", label: "简体中文", name: "Simplified Chinese" },
  { id: "zh-Hant", label: "繁體中文", name: "Traditional Chinese" },
] as const;

export type AILanguage = (typeof AI_LANGUAGES)[number]["id"] | "";

export const AI_LANGUAGE_IDS: readonly AILanguage[] = ["", ...AI_LANGUAGES.map((l) => l.id)];

/**
 * A system-prompt section that makes every AI reply use the chosen language; empty for "".
 * Structured output (JSON keys, ids, dates) and exact tokens a prompt asks for stay as specified.
 */
export function languagePrompt(language: string): string {
  const entry = AI_LANGUAGES.find((l) => l.id === language);
  if (!entry) return "";
  return [
    "",
    "",
    "## Language",
    `Write everything the user will read in ${entry.name} (${entry.label}), whatever language the request, emails or notes are in. Keep JSON keys, field names, IDs, dates, times, URLs, email addresses and any exact words these instructions require unchanged.`,
  ].join("\n");
}
