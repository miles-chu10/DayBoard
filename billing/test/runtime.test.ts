import assert from "node:assert/strict";
import { mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { build } from "esbuild";
import { Miniflare, convertV4MiniflareOptions, Response as RuntimeResponse } from "miniflare";
import Stripe from "stripe";
import { DayBoardLicenseVerifier } from "../../main/services/license/dayboard-verifier.ts";
import { LicenseService, type LicenseRecord } from "../../main/services/license/license-service.ts";
import { createUsageCheckIn } from "../../main/services/usage-checkin.ts";
import { randomToken } from "../src/crypto.ts";

const origin = "https://billing.example.test";

async function workerScript(): Promise<string> {
  const bundle = await build({
    entryPoints: [new URL("../src/index.ts", import.meta.url).pathname],
    bundle: true,
    format: "esm",
    platform: "browser",
    target: "es2022",
    write: false,
  });
  return bundle.outputFiles[0].text;
}

async function migrate(db: Awaited<ReturnType<Miniflare["getD1Database"]>>): Promise<void> {
  const dir = new URL("../migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    const migration = await readFile(new URL(file, dir), "utf8");
    // D1 exec treats newlines as statement boundaries; prepare complete migration statements.
    await db.batch(
      migration
        .split(";")
        .map((sql) => sql.trim())
        .filter(Boolean)
        .map((sql) => db.prepare(sql)),
    );
  }
}

function desktopFor(mf: Miniflare, productId: string) {
  const fetchFixture: typeof fetch = async (input, init) => {
    const response = await mf.dispatchFetch(
      String(input),
      init as Parameters<typeof mf.dispatchFetch>[1],
    );
    return new Response(await response.arrayBuffer(), {
      status: response.status,
      headers: Object.fromEntries(response.headers),
    });
  };
  let saved: LicenseRecord | null = null;
  const store = {
    read: async () => saved,
    write: async (record: LicenseRecord) => {
      saved = structuredClone(record);
    },
  };
  return new LicenseService(new DayBoardLicenseVerifier(origin, fetchFixture), store, {
    product: { issuer: origin, apiUrl: origin, productId, environment: "test" },
    trialDays: 14,
    revalidateIntervalMs: 0,
    offlineGraceDays: 30,
  });
}

test("real Worker, D1 and Stripe SDK complete delivery, desktop activation and refund safely", async () => {
  const secret = `whsec_${randomToken()}`;
  const sessions = new Map<string, Record<string, unknown>>();
  let calls = 0;
  let refunded = false;
  // The license email: the provider fails the first request and accepts later ones.
  const buyer = "runtime.buyer@example.test";
  const mails: { userAgent: string | null; idempotencyKey: string | null; body: string }[] = [];
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await workerScript(),
      compatibilityDate: "2026-09-22",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      d1Databases: ["DB"],
      d1Persist: false,
      bindings: {
        SERVICE_ORIGIN: origin,
        PRODUCT_ID: "prod_RUNTIME",
        PRICE_ID: "price_RUNTIME",
        PRICE_CURRENCY: "usd",
        ENVIRONMENT: "test",
        ACTIVATION_LIMIT: "2",
        STRIPE_SECRET_KEY: "rk_test_disposable_runtime",
        STRIPE_WEBHOOK_SECRET: secret,
        ENCRYPTION_KEY: randomToken(),
        HASH_SECRET: randomToken(),
        RESEND_API_KEY: "re_disposable_runtime",
        MAIL_FROM: "DayBoard <license@mail.example.test>",
      },
      // Every outbound request is intercepted. No provider, account or Internet call can occur.
      outboundService: async (request) => {
        const url = new URL(request.url);
        if (url.origin === "https://api.resend.com") {
          assert.equal(`${request.method} ${url.pathname}`, "POST /emails");
          assert.equal(request.headers.get("Authorization"), "Bearer re_disposable_runtime");
          mails.push({
            userAgent: request.headers.get("User-Agent"),
            idempotencyKey: request.headers.get("Idempotency-Key"),
            body: await request.text(),
          });
          return mails.length === 1
            ? new RuntimeResponse(JSON.stringify({ name: "internal_server_error" }), {
                status: 500,
              })
            : new RuntimeResponse(JSON.stringify({ id: "email_runtime" }));
        }
        assert.equal(url.origin, "https://api.stripe.com");
        calls++;
        let data: unknown;
        if (url.pathname === "/v1/prices/price_RUNTIME") {
          data = {
            id: "price_RUNTIME",
            object: "price",
            active: true,
            type: "one_time",
            unit_amount: 500,
            currency: "usd",
            product: "prod_RUNTIME",
            livemode: false,
          };
        } else if (url.pathname === "/v1/checkout/sessions" && request.method === "POST") {
          const params = new URLSearchParams(await request.text());
          assert.equal(params.get("mode"), "payment");
          assert.equal(params.get("line_items[0][price]"), "price_RUNTIME");
          assert.equal(params.get("line_items[0][quantity]"), "1");
          assert.equal(params.has("payment_method_types[0]"), false);
          assert.ok(request.headers.get("Idempotency-Key"));
          const order = params.get("client_reference_id");
          const existing = [...sessions.values()].find(
            (entry) => entry.client_reference_id === order,
          );
          if (existing) data = existing;
          else {
            const index = sessions.size + 1;
            const session = {
              id: `cs_test_runtime${index}`,
              object: "checkout.session",
              mode: "payment",
              status: "open",
              payment_status: "unpaid",
              livemode: false,
              client_reference_id: order,
              payment_intent: `pi_runtime${index}`,
              currency: "usd",
              amount_total: 1000,
              customer_details: { email: buyer },
              url: `https://checkout.stripe.com/c/pay/cs_test_runtime${index}`,
            };
            sessions.set(session.id, session);
            data = session;
          }
        } else if (/^\/v1\/checkout\/sessions\/[^/]+\/line_items$/.test(url.pathname)) {
          data = {
            object: "list",
            has_more: false,
            data: [
              {
                quantity: 1,
                price: {
                  id: "price_RUNTIME",
                  product: "prod_RUNTIME",
                  currency: "usd",
                  livemode: false,
                },
              },
            ],
          };
        } else if (url.pathname.startsWith("/v1/checkout/sessions/")) {
          data = sessions.get(url.pathname.split("/").at(-1)!);
          assert.ok(data, "requested session must belong to this disposable fixture");
        } else if (url.pathname.startsWith("/v1/payment_intents/")) {
          data = {
            id: url.pathname.split("/").at(-1),
            object: "payment_intent",
            livemode: false,
            status: "succeeded",
            currency: "usd",
            amount_received: 1000,
          };
        } else if (url.pathname === "/v1/charges/ch_runtime1") {
          data = {
            id: "ch_runtime1",
            object: "charge",
            livemode: false,
            payment_intent: "pi_runtime1",
            amount: 1000,
            amount_refunded: refunded ? 1000 : 0,
          };
        } else throw new Error(`Unexpected fixture operation: ${request.method} ${url.pathname}`);
        return new RuntimeResponse(JSON.stringify(data), {
          headers: { "Content-Type": "application/json" },
        });
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const request = (path: string, method = "GET", cookie = "", body?: unknown) =>
      mf.dispatchFetch(origin + path, {
        method,
        headers: {
          ...(cookie ? { Cookie: cookie } : {}),
          ...(body === undefined ? {} : { Origin: origin, "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const drafts = await Promise.all([request("/buy"), request("/buy")]);
    const orders = await Promise.all(
      drafts.map(async (response) => {
        assert.equal(response.status, 200);
        const html = await response.text();
        const orderId = html.match(/data-order-id="([A-Za-z0-9_-]{32})"/)?.[1];
        assert.ok(orderId);
        const cookie = response.headers.get("set-cookie")!;
        assert.match(cookie, /__Host-dayboard-order-/);
        assert.match(cookie, /Secure; HttpOnly; SameSite=Lax/);
        return { orderId, cookie: cookie.split(";")[0] };
      }),
    );
    const cookies = orders.map((o) => o.cookie).join("; ");
    for (const order of orders) {
      const response = await request("/v1/checkout", "POST", cookies, {
        orderId: order.orderId,
        quotedAmount: 500,
      });
      assert.equal(response.status, 200);
      assert.match(
        ((await response.json()) as { url: string }).url,
        /^https:\/\/checkout\.stripe\.com\//,
      );
    }
    const sdk = new Stripe("rk_test_disposable_runtime");
    const signed = async (type: string, eventId: string, objectId: string) => {
      const payload = JSON.stringify({
        id: eventId,
        object: "event",
        type,
        livemode: false,
        data: { object: { id: objectId } },
      });
      const signature = sdk.webhooks.generateTestHeaderString({ payload, secret });
      return mf.dispatchFetch(origin + "/v1/stripe/webhook", {
        method: "POST",
        headers: { "Stripe-Signature": signature },
        body: payload,
      });
    };
    const first = sessions.get("cs_test_runtime1")!;
    first.status = "complete";
    first.payment_status = "paid";
    const fulfilled = await Promise.all([
      signed("checkout.session.completed", "evt_runtime1", String(first.id)),
      signed("checkout.session.completed", "evt_runtime1", String(first.id)),
    ]);
    assert.deepEqual(
      fulfilled.map((r) => r.status),
      [200, 200],
    );
    assert.deepEqual(
      await (
        await request(`/v1/checkout/status?order=${orders[0].orderId}`, "GET", cookies)
      ).json(),
      { state: "ready" },
    );
    // The email is sent after the webhook's reply. The two deliveries of one event made one
    // attempt, which the provider failed, so the key waits for the schedule.
    const emailRow = () =>
      db
        .prepare("SELECT state,attempts FROM license_emails WHERE order_id=?")
        .bind(orders[0].orderId)
        .first<{ state: string; attempts: number }>();
    for (let waited = 0; mails.length === 0 && waited < 5000; waited += 25)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.equal(mails.length, 1);
    for (let waited = 0; (await emailRow())?.attempts !== 1 && waited < 5000; waited += 25)
      await new Promise((resolve) => setTimeout(resolve, 25));
    assert.deepEqual(await emailRow(), { state: "pending", attempts: 1 });
    const worker = await mf.getWorker();
    await worker.scheduled({ cron: "*/15 * * * *" });
    assert.equal(mails.length, 1, "the failed attempt holds the order until its retry is due");
    await db.prepare("UPDATE license_emails SET next_at=0").run();
    await worker.scheduled({ cron: "*/15 * * * *" });
    await worker.scheduled({ cron: "*/15 * * * *" });
    assert.equal(mails.length, 2);
    assert.deepEqual(await emailRow(), { state: "sent", attempts: 2 });
    assert.equal(mails[0].body, mails[1].body);
    assert.equal(mails[0].idempotencyKey, mails[1].idempotencyKey);
    assert.match(mails[1].idempotencyKey!, new RegExp(`^dayboard-license/${orders[0].orderId}/`));
    // Resend rejects requests without a User-Agent, and workerd adds none.
    assert.equal(mails[1].userAgent, "dayboard-billing/1");
    assert.equal(
      (await db.prepare("SELECT COUNT(*) n FROM license_emails").first<{ n: number }>())?.n,
      1,
    );
    assert.deepEqual(
      await (
        await request(`/v1/checkout/status?order=${orders[1].orderId}`, "GET", cookies)
      ).json(),
      { state: "pending" },
    );
    assert.equal(
      (await request("/v1/checkout/claim", "POST", "", { orderId: orders[0].orderId })).status,
      401,
    );
    const claim = await request("/v1/checkout/claim", "POST", cookies, {
      orderId: orders[0].orderId,
    });
    assert.equal(claim.status, 200);
    const { licenseKey, email } = (await claim.json()) as { licenseKey: string; email?: string };
    assert.match(licenseKey, /^DAYB_[A-Za-z0-9_-]{43}$/);
    assert.equal(email, "sent");
    const mail = JSON.parse(mails[1].body) as { to: string[]; text: string; html: string };
    assert.deepEqual(mail.to, [buyer]);
    assert.ok(mail.text.includes(licenseKey) && mail.html.includes(licenseKey));
    const desktop = desktopFor(mf, "prod_RUNTIME");
    assert.equal((await desktop.activate(licenseKey, "Disposable runtime Mac")).state, "licensed");
    assert.equal((await desktop.activate(licenseKey, "Disposable runtime Mac")).state, "licensed");
    assert.equal(
      (await db.prepare("SELECT COUNT(*) n FROM activations").first<{ n: number }>())?.n,
      1,
    );
    assert.equal(
      (await db.prepare("SELECT COUNT(*) n FROM licenses").first<{ n: number }>())?.n,
      1,
    );
    refunded = true;
    assert.equal(
      (await signed("charge.refunded", "evt_runtime_refund", "ch_runtime1")).status,
      200,
    );
    assert.equal((await desktop.refresh()).state, "invalid");
    assert.equal(
      (await request("/v1/checkout/claim", "POST", cookies, { orderId: orders[0].orderId })).status,
      409,
    );
    assert.ok(calls > 0);
  } finally {
    await mf.dispose();
  }
});

test("real Worker and D1 issue a comp key the desktop app activates, then revoke it", async () => {
  const adminToken = randomToken();
  let outbound = 0;
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await workerScript(),
      compatibilityDate: "2026-09-22",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      d1Databases: ["DB"],
      d1Persist: false,
      bindings: {
        SERVICE_ORIGIN: origin,
        PRODUCT_ID: "prod_RUNTIME",
        PRICE_ID: "price_RUNTIME",
        PRICE_CURRENCY: "usd",
        ENVIRONMENT: "test",
        ACTIVATION_LIMIT: "1",
        STRIPE_SECRET_KEY: "rk_test_disposable_runtime",
        STRIPE_WEBHOOK_SECRET: `whsec_${randomToken()}`,
        ENCRYPTION_KEY: randomToken(),
        HASH_SECRET: randomToken(),
        ADMIN_TOKEN: adminToken,
      },
      // A comp license involves no payment: Stripe or any other outbound request fails the test.
      outboundService: async () => {
        outbound++;
        throw new Error("no outbound request is expected");
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const admin = (path: string, body?: unknown, token = adminToken) =>
      mf.dispatchFetch(origin + path, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    assert.equal((await admin("/v1/admin/comp-licenses", {}, randomToken())).status, 401);
    const issued = await admin("/v1/admin/comp-licenses", { label: "beta tester 1" });
    assert.equal(issued.status, 201);
    const { licenseId, licenseKey } = (await issued.json()) as {
      licenseId: string;
      licenseKey: string;
    };
    const desktop = desktopFor(mf, "prod_RUNTIME");
    assert.equal((await desktop.activate(licenseKey, "Disposable tester Mac")).state, "licensed");
    assert.equal((await desktop.refresh()).state, "licensed");
    // The cap applies as it does to a paid key: here one Mac.
    const second = desktopFor(mf, "prod_RUNTIME");
    await assert.rejects(
      second.activate(licenseKey, "Second tester Mac"),
      /maximum number of Macs/,
    );
    assert.equal(
      (await db.prepare("SELECT COUNT(*) n FROM activations").first<{ n: number }>())?.n,
      1,
    );
    const revoked = await admin("/v1/admin/comp-licenses/revoke", { licenseId });
    assert.equal(revoked.status, 200);
    assert.equal((await desktop.refresh()).state, "invalid");
    await assert.rejects(second.activate(licenseKey, "Second tester Mac"), /has been revoked/);
    assert.equal(outbound, 0);
  } finally {
    await mf.dispose();
  }
});

test("real Worker and D1 record the desktop app's daily check-in", async (t) => {
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await workerScript(),
      compatibilityDate: "2026-09-22",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      d1Databases: ["DB"],
      d1Persist: false,
      bindings: {
        SERVICE_ORIGIN: origin,
        PRODUCT_ID: "prod_RUNTIME",
        PRICE_ID: "price_RUNTIME",
        PRICE_CURRENCY: "usd",
        ENVIRONMENT: "test",
        ACTIVATION_LIMIT: "3",
        STRIPE_SECRET_KEY: "rk_test_disposable_runtime",
        STRIPE_WEBHOOK_SECRET: `whsec_${randomToken()}`,
        ENCRYPTION_KEY: randomToken(),
        HASH_SECRET: randomToken(),
      },
      outboundService: async () => {
        throw new Error("a check-in makes no outbound request");
      },
    }),
  );
  const dir = await mkdtemp(join(tmpdir(), "dayboard-runtime-checkin-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    let licenseState = "trial";
    let day = new Date();
    const checkIn = createUsageCheckIn({
      apiUrl: origin,
      appVersion: "1.3.0-beta.20",
      statePath: join(dir, "usage-checkin.json"),
      isEnabled: async () => true,
      licenseState: async () => licenseState,
      now: () => day,
      fetch: async (input, init) => {
        const response = await mf.dispatchFetch(
          String(input),
          init as Parameters<typeof mf.dispatchFetch>[1],
        );
        return new Response(response.status === 204 ? null : await response.arrayBuffer(), {
          status: response.status,
        });
      },
    });
    assert.equal(await checkIn.runOnce(), "sent");
    // A second app day on the same server day only updates the row.
    licenseState = "licensed";
    day = new Date(day.getTime() + 24 * 60 * 60 * 1000);
    assert.equal(await checkIn.runOnce(), "sent");
    const rows = await db
      .prepare("SELECT day, first_day, app_version, license_state FROM usage_checkins")
      .all<Record<string, string>>();
    const today = new Date().toISOString().slice(0, 10);
    assert.deepEqual(rows.results, [
      { day: today, first_day: today, app_version: "1.3.0-beta.20", license_state: "licensed" },
    ]);
    const summary = await db
      .prepare("SELECT active_today, pro_30_days, installs_seen FROM usage_summary")
      .first<Record<string, number>>();
    assert.deepEqual({ ...summary }, { active_today: 1, pro_30_days: 1, installs_seen: 1 });
  } finally {
    await mf.dispose();
  }
});

test("real Worker and D1 take a signup, welcome it, send the update email once and honour its unsubscribe link", async () => {
  const adminToken = randomToken();
  const site = "https://site.runtime.test";
  const mails: {
    to: string[];
    subject: string;
    text: string;
    headers: Record<string, string>;
  }[] = [];
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: await workerScript(),
      compatibilityDate: "2026-09-22",
      compatibilityFlags: ["nodejs_compat"],
      cf: false,
      d1Databases: ["DB"],
      d1Persist: false,
      bindings: {
        SERVICE_ORIGIN: origin,
        PRODUCT_ID: "prod_RUNTIME",
        PRICE_ID: "price_RUNTIME",
        PRICE_CURRENCY: "usd",
        ENVIRONMENT: "test",
        ACTIVATION_LIMIT: "1",
        STRIPE_SECRET_KEY: "rk_test_disposable_runtime",
        STRIPE_WEBHOOK_SECRET: `whsec_${randomToken()}`,
        ENCRYPTION_KEY: randomToken(),
        HASH_SECRET: randomToken(),
        ADMIN_TOKEN: adminToken,
        SITE_ORIGIN: site,
        RESEND_API_KEY: "re_disposable_runtime",
        MAIL_FROM: "DayBoard <updates@mail.runtime.test>",
      },
      // The only outbound request allowed is the email provider's.
      outboundService: async (request: Request) => {
        assert.equal(request.url, "https://api.resend.com/emails");
        mails.push((await request.json()) as (typeof mails)[number]);
        return Response.json({ id: "email_runtime" });
      },
    }),
  );
  try {
    const db = await mf.getD1Database("DB");
    await migrate(db);
    const signup = (email: string) =>
      mf.dispatchFetch(`${origin}/v1/updates/subscribe`, {
        method: "POST",
        headers: { Origin: site, "Content-Type": "application/json" },
        body: JSON.stringify({ email, company: "" }),
      });
    const admin = (action: string, body?: unknown) =>
      mf.dispatchFetch(`${origin}/v1/admin/updates/${action}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
          Authorization: `Bearer ${adminToken}`,
          ...(body === undefined ? {} : { "Content-Type": "application/json" }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    for (const email of ["one@runtime.test", "two@runtime.test", "one@runtime.test"])
      assert.deepEqual(await (await signup(email)).json(), { ok: true });
    // Each new address gets one welcome email, sent after the reply; the repeat gets none.
    for (let i = 0; i < 50 && mails.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(
      mails.map((mail) => [mail.to[0], mail.subject]).sort(),
      ["one@runtime.test", "two@runtime.test"].map((to) => [
        to,
        "DayBoard updates: You're on the list",
      ]),
    );
    assert.match(mails[0].text, /Unsubscribe: https:\S+\/unsubscribe\?t=[a-f0-9]{32}/);
    mails.length = 0;
    const list = (await (await admin("subscribers")).json()) as { recipients: number };
    assert.equal(list.recipients, 2);
    const message = { version: "1.3.11", subject: "DayBoard 1.3.11 is out", text: "It's out." };
    const announced = await admin("mailings", { ...message, recipients: 2 });
    assert.equal(announced.status, 201);
    // Delivery runs after the reply; wait for it.
    for (let i = 0; i < 50 && mails.length < 2; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(mails.map((mail) => mail.to[0]).sort(), [
      "one@runtime.test",
      "two@runtime.test",
    ]);
    assert.equal((await admin("mailings", { ...message, recipients: 2 })).status, 409);

    const link = /Unsubscribe: (https:\S+)/.exec(mails[0].text)?.[1] ?? "";
    assert.ok(mails[0].headers["List-Unsubscribe"].startsWith(`<${link}>`));
    assert.equal((await mf.dispatchFetch(link)).status, 200);
    assert.equal(((await (await admin("subscribers")).json()) as typeof list).recipients, 2);
    const oneClick = await mf.dispatchFetch(link, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: "List-Unsubscribe=One-Click",
    });
    assert.equal(oneClick.status, 200);
    assert.equal(((await (await admin("subscribers")).json()) as typeof list).recipients, 1);
    const progress = (await (await admin("mailings?version=1.3.11")).json()) as { sent: number };
    assert.equal(progress.sent, 2);
    assert.equal(mails.length, 2);
  } finally {
    await mf.dispose();
  }
});
