import type { Env } from "./config.ts";
import { error, limit, object, readJson, securityHeaders } from "./http.ts";
import {
  FOUND_VIA_DETAIL_MAX,
  cleanFoundViaDetail,
  isFoundViaAnswer,
  isFoundViaChoice,
  type FoundViaAnswer,
  type FoundViaChoice,
} from "../../shared/found-via.ts";
import { utcDay } from "../../shared/usage-checkin.ts";

/** The same window as the daily check-ins. */
export const FOUND_VIA_RETENTION_DAYS = 400;
/**
 * Kept in app_version for an answer given on a receipt page, which has no app version. The app's
 * endpoint accepts only version numbers, so the two can't be confused.
 */
export const RECEIPT_ANSWER_SOURCE = "checkout";
const DAY_MS = 24 * 60 * 60 * 1000;

/** Stores one answer with today's date (UTC, the server's clock) and drops expired ones. */
export async function storeFoundVia(env: Env, answer: FoundViaAnswer): Promise<void> {
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO found_via_answers (day,choice,detail,app_version,license_state) VALUES (?,?,?,?,?)",
    ).bind(
      utcDay(new Date(now)),
      answer.choice,
      answer.detail ?? null,
      answer.appVersion,
      answer.licenseState,
    ),
    env.DB.prepare("DELETE FROM found_via_answers WHERE day < ?").bind(
      utcDay(new Date(now - FOUND_VIA_RETENTION_DAYS * DAY_MS)),
    ),
  ]);
}

/**
 * Stores one "How did you find DayBoard?" answer from the app. Nothing from the request other than
 * the validated answer is stored, so a row can't be tied to an install, a license or an address.
 */
export async function foundViaAnswer(request: Request, env: Env): Promise<Response> {
  if (request.method !== "POST") return error(405, "method_not_allowed");
  if (!(await limit(request, env, "feedback:found-via", 5))) return error(429, "rate_limited");
  let input: unknown;
  try {
    input = await readJson(request, 1024);
  } catch {
    return error(400, "invalid_body");
  }
  if (!isFoundViaAnswer(input)) return error(400, "invalid_answer");
  await storeFoundVia(env, input);
  return new Response(null, { status: 204, headers: securityHeaders });
}

/** The receipt form's body: exactly the order, a listed choice and the optional text, cleaned. */
export function receiptAnswerFromBody(
  value: unknown,
): { orderId: string; choice: FoundViaChoice; detail?: string } | null {
  if (!object(value)) return null;
  const { orderId, choice, detail = "", ...rest } = value;
  if (
    Object.keys(rest).length ||
    typeof orderId !== "string" ||
    !isFoundViaChoice(choice) ||
    typeof detail !== "string" ||
    detail.length > FOUND_VIA_DETAIL_MAX
  )
    return null;
  return { orderId, choice, detail: cleanFoundViaDetail(detail) || undefined };
}
