/**
 * The one-time "How did you find DayBoard?" answer, shared by the desktop app and the license
 * service. It carries the choice, an optional short detail the person typed, the app version and
 * the license state. No install ID, license key or account: an answer can't be tied to anything.
 */

import {
  USAGE_APP_VERSION_PATTERN,
  isUsageLicenseState,
  type UsageLicenseState,
} from "./usage-checkin.js";

export const FOUND_VIA_PATH = "/v1/feedback/found-via";

/** The app's card and the receipt page offer the same choices in this order. */
export const FOUND_VIA_CHOICES = [
  { value: "search", label: "Google or another search" },
  { value: "youtube", label: "YouTube" },
  { value: "reddit", label: "Reddit" },
  { value: "producthunt", label: "Product Hunt" },
  { value: "friend", label: "A friend or colleague" },
  { value: "other", label: "Something else" },
] as const;
export type FoundViaChoice = (typeof FOUND_VIA_CHOICES)[number]["value"];

export const FOUND_VIA_DETAIL_MAX = 200;

export interface FoundViaAnswer {
  choice: FoundViaChoice;
  /** What the person typed, trimmed; left out when empty. */
  detail?: string;
  appVersion: string;
  licenseState: UsageLicenseState;
}

/** Whether the Home card should ask, and whether this build can send an answer at all. */
export interface FoundViaStatus {
  show: boolean;
}

export function isFoundViaChoice(value: unknown): value is FoundViaChoice {
  return FOUND_VIA_CHOICES.some((choice) => choice.value === value);
}

/** Trimmed, with runs of whitespace (and any control characters) collapsed to one space. */
export function cleanFoundViaDetail(value: string): string {
  return value
    .replace(/[\s\p{Cc}]+/gu, " ")
    .trim()
    .slice(0, FOUND_VIA_DETAIL_MAX)
    .trim();
}

/** Exactly the known fields, each valid. Anything extra is refused, so nothing else gets stored. */
export function isFoundViaAnswer(value: unknown): value is FoundViaAnswer {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const { choice, detail, appVersion, licenseState, ...rest } = value as Record<string, unknown>;
  return (
    Object.keys(rest).length === 0 &&
    isFoundViaChoice(choice) &&
    (detail === undefined ||
      (typeof detail === "string" &&
        detail.length > 0 &&
        detail === cleanFoundViaDetail(detail))) &&
    typeof appVersion === "string" &&
    USAGE_APP_VERSION_PATTERN.test(appVersion) &&
    isUsageLicenseState(licenseState)
  );
}
