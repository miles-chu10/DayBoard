// The one-time "How did you find DayBoard?" question. Home asks from the day after a release
// build first runs with it, and only once: an answer or "Not now" ends it for good. Nothing is
// sent unless the person presses Send, and then only the choice, the optional text they typed,
// the app version and the license state. No install ID, license key or account goes with it.

import {
  FOUND_VIA_PATH,
  cleanFoundViaDetail,
  isFoundViaChoice,
  type FoundViaAnswer,
} from "../../shared/found-via.js";
import { isUsageLicenseState, utcDay } from "../../shared/usage-checkin.js";
import { readFileIfExists, writeFileAtomic } from "./file-store.js";

const TIMEOUT_MS = 10_000;

interface FoundViaRecord {
  /** UTC day this install first could have been asked. */
  firstDay: string;
  done: "answered" | "dismissed" | null;
}

export interface FoundViaOptions {
  /** The license service origin, e.g. https://api.getdayboard.com. */
  apiUrl: string;
  appVersion: string;
  /** JSON file under userData holding the first day and whether the question is done. */
  statePath: string;
  /** The cached license state; must not contact the license service or start the trial. */
  licenseState: () => Promise<string>;
  fetch?: typeof fetch;
  now?: () => Date;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

export function createFoundVia(options: FoundViaOptions) {
  const send = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());

  async function read(): Promise<FoundViaRecord | null> {
    const raw = await readFileIfExists(options.statePath);
    if (!raw) return null;
    try {
      const value = JSON.parse(raw.toString("utf8")) as Partial<FoundViaRecord> | null;
      if (typeof value?.firstDay === "string" && DAY.test(value.firstDay))
        return {
          firstDay: value.firstDay,
          done: value.done === "answered" || value.done === "dismissed" ? value.done : null,
        };
    } catch {
      // A damaged file starts the wait again below.
    }
    return null;
  }

  async function write(record: FoundViaRecord): Promise<void> {
    await writeFileAtomic(options.statePath, `${JSON.stringify(record)}\n`);
  }

  /** Whether Home should ask now. The first call only notes the day, so day one is never asked. */
  async function shouldAsk(): Promise<boolean> {
    const today = utcDay(now());
    const record = await read();
    if (!record) {
      await write({ firstDay: today, done: null });
      return false;
    }
    return record.done === null && today > record.firstDay;
  }

  async function finish(done: "answered" | "dismissed"): Promise<void> {
    const record = await read();
    await write({ firstDay: record?.firstDay ?? utcDay(now()), done });
  }

  /** Sends the answer. True once the service accepted it; false leaves the question open. */
  async function submit(choice: unknown, detail: unknown): Promise<boolean> {
    if (!isFoundViaChoice(choice)) throw new Error("Unknown choice");
    const licenseState = await options.licenseState();
    if (!isUsageLicenseState(licenseState)) return false;
    const text = typeof detail === "string" ? cleanFoundViaDetail(detail) : "";
    const body: FoundViaAnswer = {
      choice,
      ...(text ? { detail: text } : {}),
      appVersion: options.appVersion,
      licenseState,
    };
    try {
      const response = await send(`${options.apiUrl}${FOUND_VIA_PATH}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      void response.body?.cancel().catch(() => undefined);
      if (!response.ok) return false;
    } catch {
      return false;
    }
    await finish("answered");
    return true;
  }

  return { shouldAsk, submit, dismiss: () => finish("dismissed") };
}
