import type { Env } from "./config.ts";
import { error, limit, readJson, securityHeaders } from "./http.ts";
import { isFoundViaAnswer } from "../../shared/found-via.ts";
import { utcDay } from "../../shared/usage-checkin.ts";

/** The same window as the daily check-ins. */
export const FOUND_VIA_RETENTION_DAYS = 400;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Stores one "How did you find DayBoard?" answer from the app. The day comes from the server's
 * clock. Nothing from the request other than the validated answer is stored, so a row can't be
 * tied to an install, a license or an address.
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
  const now = Date.now();
  await env.DB.batch([
    env.DB.prepare(
      "INSERT INTO found_via_answers (day,choice,detail,app_version,license_state) VALUES (?,?,?,?,?)",
    ).bind(
      utcDay(new Date(now)),
      input.choice,
      input.detail ?? null,
      input.appVersion,
      input.licenseState,
    ),
    env.DB.prepare("DELETE FROM found_via_answers WHERE day < ?").bind(
      utcDay(new Date(now - FOUND_VIA_RETENTION_DAYS * DAY_MS)),
    ),
  ]);
  return new Response(null, { status: 204, headers: securityHeaders });
}
