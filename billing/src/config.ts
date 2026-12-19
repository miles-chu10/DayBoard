export interface Env {
  DB: D1Database;
  SERVICE_ORIGIN: string;
  PRODUCT_ID: string;
  PRICE_ID: string;
  /** Optional. The price sold from LAUNCH_PRICE_ENDS on. Unset: PRICE_ID stays on sale. */
  REGULAR_PRICE_ID?: string;
  PRICE_CURRENCY: string;
  ENVIRONMENT: string;
  ACTIVATION_LIMIT: string;
  STRIPE_SECRET_KEY: string;
  STRIPE_WEBHOOK_SECRET: string;
  ENCRYPTION_KEY: string;
  HASH_SECRET: string;
  SITE_ORIGIN?: string;
  /** Optional bearer token for the /v1/admin/ routes. Unset or shorter than 32 characters: 503. */
  ADMIN_TOKEN?: string;
  /** Optional Resend API key. With MAIL_FROM, it turns on the license key email. */
  RESEND_API_KEY?: string;
  /** Optional sender of the license key email: an address, or `Name <address>`. */
  MAIL_FROM?: string;
  /** Optional postal address shown at the foot of update emails, on one line. */
  UPDATES_POSTAL_ADDRESS?: string;
}

export interface Config {
  origin: string;
  productId: string;
  priceId: string;
  regularPriceId: string | null;
  currency: string;
  environment: "test" | "live";
  activationLimit: number;
}

export function config(env: Env): Config {
  const origin = new URL(env.SERVICE_ORIGIN);
  if (
    origin.protocol !== "https:" ||
    origin.origin !== env.SERVICE_ORIGIN ||
    origin.username ||
    origin.password
  )
    throw new Error("SERVICE_ORIGIN must be an HTTPS origin");
  if (!/^prod_[A-Za-z0-9]+$/.test(env.PRODUCT_ID) || !/^price_[A-Za-z0-9]+$/.test(env.PRICE_ID))
    throw new Error("product and price IDs required");
  const regular = env.REGULAR_PRICE_ID?.trim() || null;
  if (regular !== null && (!/^price_[A-Za-z0-9]+$/.test(regular) || regular === env.PRICE_ID))
    throw new Error("regular price ID invalid");
  if (!/^[a-z]{3}$/.test(env.PRICE_CURRENCY)) throw new Error("currency required");
  if (env.ENVIRONMENT !== "test" && env.ENVIRONMENT !== "live")
    throw new Error("environment required");
  if (!/^[1-9][0-9]?$/.test(env.ACTIVATION_LIMIT)) throw new Error("activation limit required");
  if (
    !new RegExp(`^(sk|rk)_${env.ENVIRONMENT}_`).test(env.STRIPE_SECRET_KEY ?? "") ||
    !env.STRIPE_WEBHOOK_SECRET?.startsWith("whsec_")
  )
    throw new Error("Stripe secrets and mode must match");
  if (
    !/^[A-Za-z0-9_-]{43}$/.test(env.ENCRYPTION_KEY) ||
    !env.HASH_SECRET ||
    env.HASH_SECRET.length < 32 ||
    !env.DB
  )
    throw new Error("database or crypto secrets missing");
  return {
    origin: origin.origin,
    productId: env.PRODUCT_ID,
    priceId: env.PRICE_ID,
    regularPriceId: regular,
    currency: env.PRICE_CURRENCY,
    environment: env.ENVIRONMENT,
    activationLimit: Number(env.ACTIVATION_LIMIT),
  };
}

// First minute of the regular price: December 31, 2026, 11:59 PM PST. The app's countdown
// (renderer/lib/license.ts) uses the same instant.
export const LAUNCH_PRICE_ENDS = Date.UTC(2027, 0, 1, 7, 59);

// The page, quote check and Stripe lookup must all agree on the same base price in cents.
export const LAUNCH_AMOUNT = 500;
export const REGULAR_AMOUNT = 900;
export const salePrice = (cfg: Config, now = Date.now()) =>
  cfg.regularPriceId !== null && now >= LAUNCH_PRICE_ENDS
    ? { priceId: cfg.regularPriceId, amount: REGULAR_AMOUNT }
    : { priceId: cfg.priceId, amount: LAUNCH_AMOUNT };

// Prices a paid session may carry. A session opened at the launch price before the switch
// and paid after it still gets its key; the order row ties every session to this Worker.
export const paidPriceIds = (cfg: Config) =>
  cfg.regularPriceId === null ? [cfg.priceId] : [cfg.priceId, cfg.regularPriceId];

// How long a browser keeps access to its checkout order and receipt page.
export const ORDER_ACCESS_DAYS = 7;

// The website's exact HTTPS origin, or null when SITE_ORIGIN is missing or not an origin.
export function siteOrigin(env: Pick<Env, "SITE_ORIGIN">): string | null {
  try {
    const url = new URL(env.SITE_ORIGIN ?? "");
    return url.protocol === "https:" && url.origin === env.SITE_ORIGIN ? url.origin : null;
  } catch {
    return null;
  }
}
