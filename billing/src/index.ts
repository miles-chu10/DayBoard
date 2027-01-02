import Stripe from "stripe";
import { admin } from "./admin.ts";
import { assets } from "./assets.ts";
import { waitlistClosed, type WaitUntil } from "./beta.ts";
import { checkout } from "./checkout.ts";
import { config, type Env } from "./config.ts";
import { error } from "./http.ts";
import { retryLicenseEmails } from "./license-email.ts";
import { licenses } from "./licenses.ts";
import type { Send } from "./mail.ts";
import {
  SUBSCRIBE_PATH,
  UNSUBSCRIBE_PATH,
  deliverUpdates,
  subscribe,
  unsubscribe,
} from "./updates.ts";
import { foundViaAnswer } from "./found-via.ts";
import { usageCheckIn } from "./usage.ts";
import { webhook } from "./webhook.ts";
import { FOUND_VIA_PATH } from "../../shared/found-via.ts";
import { USAGE_CHECKIN_PATH } from "../../shared/usage-checkin.ts";

// The closed waitlist route and its legacy alias, answered 410 so old cached pages fail cleanly.
const SIGNUP_PATHS = ["/v1/waitlist", "/v1/beta-signup"];

export type StripeFactory = (env: Env) => Stripe;
export function createWorker(
  stripeFactory: StripeFactory = (env) =>
    new Stripe(env.STRIPE_SECRET_KEY, {
      httpClient: Stripe.createFetchHttpClient(),
    }),
  // Wrapped, because Workers reject a bare `fetch` called as another object's method.
  send: Send = (url, init) => fetch(url, init),
) {
  return {
    async fetch(request: Request, env: Env, ctx?: WaitUntil): Promise<Response> {
      const requestUrl = new URL(request.url);
      if (SIGNUP_PATHS.includes(requestUrl.pathname)) return waitlistClosed();
      let cfg;
      try {
        cfg = config(env);
      } catch {
        return error(503, "service_unconfigured");
      }
      const url = new URL(request.url);
      if (url.origin !== cfg.origin) return error(403, "origin_mismatch");
      const path = url.pathname;
      try {
        if (path === "/v1/stripe/webhook")
          return await webhook(request, env, cfg, stripeFactory(env), send, ctx);
        if (path.startsWith("/v1/licenses/")) return await licenses(request, env, cfg);
        if (path === USAGE_CHECKIN_PATH) return await usageCheckIn(request, env);
        if (path === FOUND_VIA_PATH) return await foundViaAnswer(request, env);
        if (path.startsWith("/v1/admin/")) return await admin(request, env, cfg, send, ctx);
        if (path === SUBSCRIBE_PATH) return await subscribe(request, env, cfg, send, ctx);
        if (path === UNSUBSCRIBE_PATH) return await unsubscribe(request, env);
        if (
          [
            "/buy",
            "/receipt",
            "/buy.js",
            "/receipt.js",
            ...Object.keys(assets),
            "/v1/checkout",
            "/v1/checkout/status",
            "/v1/checkout/claim",
            "/v1/checkout/found-via",
          ].includes(path)
        )
          return await checkout(request, env, cfg, stripeFactory(env));
        return error(404, "not_found");
      } catch {
        return error(503, "service_unavailable");
      }
    },
    /** The Cron Trigger: sends license key and update emails that haven't been sent yet. */
    async scheduled(_controller: unknown, env: Env): Promise<void> {
      let cfg;
      try {
        cfg = config(env);
      } catch {
        return;
      }
      await retryLicenseEmails(env, cfg, stripeFactory(env), send);
      await deliverUpdates(env, cfg, send);
    },
  };
}
export default createWorker();
