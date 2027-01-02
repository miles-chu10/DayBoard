import type { AccountsStatus } from "../../main/shared-types";
import { nothingConnected } from "./home";

export type SetupStepId = "reminders" | "calendar" | "google" | "gmail" | "login" | "ai";

export interface SetupStep {
  id: SetupStepId;
  done: boolean;
  /** Listed, but never holds the checklist open. */
  optional?: true;
}

export interface SetupInput {
  accounts: AccountsStatus;
  /** Undefined while macOS is still being asked. */
  openAtLogin: boolean | undefined;
  aiEnabled: boolean;
}

/**
 * Home's setup steps, one-click ones first: macOS grants Reminders and Calendar access from a
 * single prompt, while Google needs a browser sign-in and Gmail an app password on top of it.
 */
export function setupSteps({ accounts, openAtLogin, aiEnabled }: SetupInput): SetupStep[] {
  const steps: SetupStep[] = [
    { id: "reminders", done: accounts.reminders === "full-access" },
    { id: "calendar", done: accounts.calendar === "full-access" },
  ];
  // A build without a Google client can't offer the sign-in.
  if (accounts.google.connected || accounts.google.hasCredentials)
    steps.push({ id: "google", done: accounts.google.connected });
  // Gmail signs in as the Google account, so it follows Google.
  // Another email account does the same job.
  const otherMail = accounts.otherMail?.connected === true;
  if (accounts.google.connected || otherMail)
    steps.push({ id: "gmail", done: otherMail || accounts.gmail.connected });
  if (openAtLogin !== undefined) steps.push({ id: "login", done: openAtLogin });
  steps.push({ id: "ai", done: aiEnabled, optional: true });
  return steps;
}

export function setupProgress(steps: SetupStep[]): { done: number; total: number } {
  const required = steps.filter((step) => !step.optional);
  return { done: required.filter((step) => step.done).length, total: required.length };
}

/** Nothing left that the checklist would wait for. */
export function setupComplete(steps: SetupStep[]): boolean {
  const { done, total } = setupProgress(steps);
  return done === total;
}

/**
 * Whether Home shows the checklist. An empty board always does, since there is nothing else to
 * see; after that it stays for a new install until every step is done or it's hidden.
 */
export function setupChecklistShown(input: {
  accounts: AccountsStatus | undefined;
  enabled: boolean;
  demo: boolean;
}): boolean {
  if (input.demo || !input.accounts) return false;
  return input.enabled || nothingConnected(input.accounts);
}
