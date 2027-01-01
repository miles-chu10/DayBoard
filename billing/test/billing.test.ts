import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { afterEach, test } from "node:test";
import Stripe from "stripe";
import { createWorker } from "../src/index.ts";
import { randomToken } from "../src/crypto.ts";
import type { Env } from "../src/config.ts";
import { LocalDb } from "./local-db.ts";
import { buyScript, receiptScript } from "../src/pages.ts";
import { FOUND_VIA_CHOICES } from "../../shared/found-via.ts";

const origin = "https://billing.example.test";
const secret = "whsec_disposable_only";
const adminToken = randomToken();
const realStripe = new Stripe("sk_test_disposable_only", {
  httpClient: Stripe.createFetchHttpClient(),
});
const dbs: LocalDb[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function setup() {
  const db = new LocalDb();
  dbs.push(db);
  const env: Env = {
    DB: db as unknown as D1Database,
    SERVICE_ORIGIN: origin,
    PRODUCT_ID: "prod_TEST",
    PRICE_ID: "price_TEST",
    PRICE_CURRENCY: "usd",
    ENVIRONMENT: "test",
    ACTIVATION_LIMIT: "2",
    STRIPE_SECRET_KEY: "sk_test_disposable_only",
    STRIPE_WEBHOOK_SECRET: secret,
    ENCRYPTION_KEY: randomToken(),
    HASH_SECRET: randomToken(),
    ADMIN_TOKEN: adminToken,
  };
  const state = {
    priceOk: true,
    priceAmount: undefined as number | null | undefined,
    onPriceRead: undefined as (() => void) | undefined,
    paid: true,
    paymentOk: true,
    mode: true,
    productOk: true,
    refund: 0,
    throwStripe: false,
    loseCreateResponse: false,
    chargeCurrency: "usd",
    paymentCurrency: "",
    linePriceId: "price_TEST",
  };
  const session = {
    id: "cs_test_disposable",
    mode: "payment",
    status: "complete",
    payment_status: "paid",
    livemode: false,
    client_reference_id: "",
    payment_intent: "pi_test_disposable",
    currency: "usd",
    amount_total: 3000,
    url: "https://checkout.stripe.test/disposable",
  };
  const sessions = new Map<string, typeof session>();
  const idsByCookie = new Map<string, string>();
  let lastOrderId = "";
  let creates = 0;
  const createParams: Record<string, unknown>[] = [];
  const createKeys: string[] = [];
  const fake = {
    webhooks: realStripe.webhooks,
    prices: {
      async retrieve(priceId: string) {
        if (state.throwStripe) throw new Error("transient Stripe error");
        state.onPriceRead?.();
        const amount = priceId === "price_REGULAR" ? 900 : 500;
        return {
          id: priceId,
          unit_amount: state.priceAmount === undefined ? amount : state.priceAmount,
          active: state.priceOk,
          type: "one_time",
          currency: "usd",
          product: "prod_TEST",
          livemode: false,
        };
      },
    },
    checkout: {
      sessions: {
        async create(params: { client_reference_id: string }, options: { idempotencyKey: string }) {
          if (state.throwStripe) throw new Error("transient Stripe error");
          createKeys.push(options.idempotencyKey);
          creates++;
          createParams.push(params);
          const created =
            creates === 1
              ? session
              : {
                  ...session,
                  id: `cs_test_disposable_${creates}`,
                  payment_intent: `pi_test_disposable_${creates}`,
                  url: `https://checkout.stripe.test/disposable_${creates}`,
                };
          created.client_reference_id = params.client_reference_id;
          sessions.set(created.id, created);
          if (state.loseCreateResponse) throw new Error("lost Stripe response");
          return created;
        },
        async retrieve(sessionId: string) {
          if (state.throwStripe) throw new Error("transient Stripe error");
          const found = sessions.get(sessionId);
          if (!found) throw new Error("session missing");
          return {
            ...found,
            currency: state.chargeCurrency,
            payment_status: state.paid ? "paid" : "unpaid",
            livemode: !state.mode,
          };
        },
        async listLineItems() {
          if (state.throwStripe) throw new Error("transient Stripe error");
          return {
            has_more: false,
            data: [
              {
                quantity: 1,
                price: {
                  id: state.linePriceId,
                  product: state.productOk ? "prod_TEST" : "prod_OTHER",
                  currency: "usd",
                  livemode: false,
                },
              },
            ],
          };
        },
      },
    },
    paymentIntents: {
      async retrieve() {
        if (state.throwStripe) throw new Error("transient Stripe error");
        return {
          id: "pi_test_disposable",
          livemode: false,
          status: state.paymentOk ? "succeeded" : "requires_payment_method",
          currency: state.paymentCurrency || state.chargeCurrency,
          amount_received: 3000,
        };
      },
    },
    charges: {
      async retrieve() {
        return {
          id: "ch_test_disposable",
          livemode: false,
          payment_intent: "pi_test_disposable",
          amount: 3000,
          amount_refunded: state.refund,
        };
      },
    },
    disputes: {
      async retrieve() {
        return { id: "dp_test_disposable", livemode: false, charge: "ch_test_disposable" };
      },
    },
  } as unknown as Stripe;
  const worker = createWorker(() => fake);
  async function call(
    path: string,
    method = "GET",
    cookie = "",
    body?: unknown,
    headers: Record<string, string> = {},
  ) {
    const explicitBody = body !== undefined;
    if (path === "/v1/checkout/status") path += `?order=${idsByCookie.get(cookie) ?? lastOrderId}`;
    if (path === "/v1/checkout/claim" && body === undefined)
      body = { orderId: idsByCookie.get(cookie) ?? lastOrderId };
    const request = new Request(origin + path, {
      method,
      headers: {
        ...(cookie ? { Cookie: cookie } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(explicitBody ? { Origin: origin } : {}),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    return worker.fetch(request, env);
  }
  async function quote(path = "/buy") {
    const buy = await call(path);
    assert.equal(buy.status, 200);
    const html = await buy.text();
    const orderId = html.match(/data-order-id="([A-Za-z0-9_-]{32})"/)?.[1];
    assert.ok(orderId);
    const cookie = buy.headers.get("Set-Cookie")!.split(";")[0];
    assert.match(cookie, new RegExp(`^__Host-dayboard-order-${orderId}=`));
    idsByCookie.set(cookie, orderId);
    lastOrderId = orderId;
    const quotedAmount = Number(html.match(/data-quoted-amount="([0-9]+)"/)?.[1]);
    assert.ok(Number.isSafeInteger(quotedAmount));
    return { cookie, orderId, quotedAmount };
  }
  async function newOrder() {
    const { cookie, orderId, quotedAmount } = await quote();
    const response = await call("/v1/checkout", "POST", cookie, { orderId, quotedAmount });
    assert.equal(response.status, 200);
    return { cookie, orderId, response };
  }
  async function order() {
    return (await newOrder()).cookie;
  }
  async function signed(type: string, eventId: string, objectId = "cs_test_disposable") {
    const payload = JSON.stringify({
      id: eventId,
      object: "event",
      type,
      livemode: false,
      data: { object: { id: objectId } },
    });
    const signature = realStripe.webhooks.generateTestHeaderString({ payload, secret });
    return worker.fetch(
      new Request(origin + "/v1/stripe/webhook", {
        method: "POST",
        headers: { "Stripe-Signature": signature },
        body: payload,
      }),
      env,
    );
  }
  return {
    db,
    env,
    state,
    session,
    sessions,
    call,
    order,
    quote,
    newOrder,
    signed,
    createParams,
    createKeys,
    get creates() {
      return creates;
    },
  };
}

async function fulfilled() {
  const fixture = setup();
  const cookie = await fixture.order();
  assert.equal((await fixture.signed("checkout.session.completed", "evt_paid")).status, 200);
  const claim = await fixture.call("/v1/checkout/claim", "POST", cookie, undefined, {
    Origin: origin,
  });
  assert.equal(claim.status, 200);
  const { licenseKey } = (await claim.json()) as { licenseKey: string };
  return { ...fixture, cookie, licenseKey };
}

test("raw signature failure and wrong environment reject without writes", async () => {
  const f = setup();
  await f.order();
  const bad = await f.call("/v1/stripe/webhook", "POST", "", undefined, {
    "Stripe-Signature": "bad",
  });
  assert.equal(bad.status, 400);
  const payload = JSON.stringify({
    id: "evt_live",
    object: "event",
    type: "checkout.session.completed",
    livemode: true,
    data: { object: { id: f.session.id } },
  });
  const sig = realStripe.webhooks.generateTestHeaderString({ payload, secret });
  assert.equal(
    (
      await createWorker(() => realStripe).fetch(
        new Request(origin + "/v1/stripe/webhook", {
          method: "POST",
          headers: { "Stripe-Signature": sig },
          body: payload,
        }),
        f.env,
      )
    ).status,
    400,
  );
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
});

test("authoritative paid, product, and mode checks", async () => {
  for (const failure of ["paymentOk", "mode", "productOk"] as const) {
    const f = setup();
    await f.order();
    f.state[failure] = false;
    assert.equal((await f.signed("checkout.session.completed", `evt_${failure}`)).status, 503);
    assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
  }
});

test("checkout uses Managed Payments and accepts a buyer paying in a local currency", async () => {
  const f = setup();
  await f.order();
  assert.deepEqual(f.createParams[0].managed_payments, { enabled: true });
  assert.equal("automatic_tax" in f.createParams[0], false);
  assert.equal("payment_method_types" in f.createParams[0], false);
  f.state.chargeCurrency = "eur";
  assert.equal((await f.signed("checkout.session.completed", "evt_local")).status, 200);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 1);
});

test("the regular price takes over at 11:59 PM PST on December 31 without breaking launch-price sessions", async (t) => {
  const end = Date.UTC(2027, 0, 1, 7, 59);
  const lineItems = (f: ReturnType<typeof setup>) =>
    f.createParams.map((params) => (params.line_items as { price: string }[])[0].price);
  // Without a regular price configured, nothing switches.
  t.mock.method(Date, "now", () => end + 60_000);
  const unset = setup();
  await unset.order();
  assert.deepEqual(lineItems(unset), ["price_TEST"]);
  assert.match(await (await unset.call("/buy")).text(), /\$5 once \(launch price\)/);

  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  // One minute before: launch price, launch copy.
  t.mock.method(Date, "now", () => end - 60_000);
  const early = await f.newOrder();
  assert.match(await (await f.call("/buy")).text(), /\$5 once \(launch price\)/);
  // From 11:59 PM PST: regular price and copy for new sessions.
  t.mock.method(Date, "now", () => end);
  const buy = await (await f.call("/buy")).text();
  assert.match(buy, /\$9 once\. No subscription\./);
  assert.match(buy, /<b>\$9<\/b>/);
  assert.doesNotMatch(buy, /\$5 once|launch price ends/);
  await f.newOrder();
  assert.deepEqual(lineItems(f), ["price_TEST", "price_REGULAR"]);
  // Even if the current price is misconfigured, a lost response resumes the pending session.
  f.state.priceAmount = 1900;
  const retry = await f.call("/v1/checkout", "POST", early.cookie, {
    orderId: early.orderId,
    quotedAmount: 500,
  });
  assert.deepEqual(await retry.json(), { url: f.session.url });
  assert.equal(f.creates, 2);
  // The session opened at $5 before the switch, paid after it, still mints its key.
  f.state.linePriceId = "price_TEST";
  assert.equal((await f.signed("checkout.session.completed", "evt_launch_late")).status, 200);
  const claim = await f.call("/v1/checkout/claim", "POST", early.cookie, undefined, {
    Origin: origin,
  });
  assert.equal(claim.status, 200);
  // Reopening that order reuses its $5 session instead of making a new one.
  assert.equal(
    (await f.call("/v1/checkout", "POST", early.cookie, { orderId: early.orderId })).status,
    200,
  );
  assert.equal(f.creates, 2);
  // A replayed event mints no second key.
  assert.equal((await f.signed("checkout.session.completed", "evt_launch_late")).status, 200);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 1);
  // The regular-price session mints its own key.
  f.state.linePriceId = "price_REGULAR";
  assert.equal(
    (await f.signed("checkout.session.completed", "evt_regular", "cs_test_disposable_2")).status,
    200,
  );
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 2);
});

test("an open $5 tab needs a second click at $9, keeping the same order and source", async (t) => {
  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  const cutoff = Date.UTC(2027, 0, 1, 7, 59);
  let now = cutoff - 1;
  t.mock.method(Date, "now", () => now);
  const { cookie, orderId, quotedAmount } = await f.quote("/buy?from=pricing");
  assert.equal(quotedAmount, 500);
  const button = {
    dataset: { orderId, source: "pricing", quotedAmount: String(quotedAmount) },
    disabled: false,
    textContent: "",
    onclick: async (event: { detail: number }) => {
      assert.fail(`buy script did not attach for click ${event.detail}`);
    },
  };
  const message = { textContent: "" };
  const fields: Record<string, { textContent: string }> = {
    ".price": { textContent: "" },
    ".lede": { textContent: "" },
    ".total b": { textContent: "$5" },
  };
  const redirects: string[] = [];
  const statuses: number[] = [];
  new Function("document", "fetch", "location", buyScript)(
    {
      getElementById: (id: string) => (id === "buy" ? button : message),
      querySelector: (selector: string) => fields[selector],
    },
    async (url: string, init: RequestInit) => {
      const response = await f.call(url, init.method, cookie, JSON.parse(String(init.body)));
      statuses.push(response.status);
      return response;
    },
    { assign: (url: string) => redirects.push(url) },
  );
  now = cutoff;
  t.mock.timers.enable({ apis: ["setTimeout"] });
  await button.onclick({ detail: 1 });
  assert.deepEqual(statuses, [409]);
  assert.deepEqual(redirects, []);
  assert.equal(f.creates, 0);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM orders").get()!.n, 0);
  assert.match(fields[".price"].textContent, /\$9 once/);
  assert.match(fields[".lede"].textContent, /launch price ended/);
  // After the switch the page shows one price: no $5 figure next to the $9 total.
  assert.doesNotMatch(fields[".lede"].textContent, /\$5/);
  assert.equal(fields[".total b"].textContent, "$9");
  assert.match(message.textContent, /price changed to \$9/);
  assert.match(button.textContent, /Confirm \$9/);
  // Touch taps can both report detail 1. A mouse double-click reports 2 on the second click.
  assert.equal(button.disabled, true);
  t.mock.timers.tick(200);
  await button.onclick({ detail: 1 });
  t.mock.timers.tick(400);
  assert.equal(button.disabled, false);
  await button.onclick({ detail: 2 });
  assert.deepEqual(statuses, [409]);
  assert.equal(f.creates, 0);
  const click = () => button.onclick({ detail: 1 });
  await Promise.all([click(), click()]);
  assert.deepEqual(statuses, [409, 200]);
  assert.deepEqual(redirects, [f.session.url]);
  assert.equal(f.creates, 1);
  assert.deepEqual(f.createParams[0].metadata, { order_id: orderId, source: "pricing" });
  assert.deepEqual(f.createParams[0].line_items, [{ price: "price_REGULAR", quantity: 1 }]);
});

test("invalid quotes cannot start checkout and claim accepts no quote", async (t) => {
  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  t.mock.method(Date, "now", () => Date.UTC(2027, 0, 1, 8));
  const { cookie, orderId } = await f.quote();
  for (const quotedAmount of [undefined, 500, 1900]) {
    const response = await f.call("/v1/checkout", "POST", cookie, { orderId, quotedAmount });
    assert.equal(response.status, 409);
    const body = (await response.json()) as { error: string; offer: { amount: number } };
    assert.equal(body.error, "price_changed");
    assert.equal(body.offer.amount, 900);
    assert.equal("url" in body, false);
  }
  for (const quotedAmount of ["900", null, 900.1]) {
    const response = await f.call("/v1/checkout", "POST", cookie, { orderId, quotedAmount });
    assert.equal(response.status, 400);
  }
  const payload = { orderId, quotedAmount: 900 };
  assert.equal((await f.call("/v1/checkout/claim", "POST", cookie, payload)).status, 400);
  assert.equal(f.creates, 0);
});

test("the cutoff during a Stripe price lookup requires a new quote", async (t) => {
  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  const cutoff = Date.UTC(2027, 0, 1, 7, 59);
  let now = cutoff - 1;
  t.mock.method(Date, "now", () => now);
  const { cookie, orderId, quotedAmount } = await f.quote();
  f.state.onPriceRead = () => {
    now = cutoff;
  };
  const res = await f.call("/v1/checkout", "POST", cookie, { orderId, quotedAmount });
  assert.equal(res.status, 409);
  assert.equal(f.creates, 0);
});

test("a lost Stripe create response cannot strand the next quote on the old key", async (t) => {
  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  const cutoff = Date.UTC(2027, 0, 1, 7, 59);
  let now = cutoff - 1;
  t.mock.method(Date, "now", () => now);
  const { cookie, orderId } = await f.quote("/buy?from=pricing");
  const source = "pricing";
  const submit = (quotedAmount: number) =>
    f.call("/v1/checkout", "POST", cookie, { orderId, source, quotedAmount });
  f.state.loseCreateResponse = true;
  assert.equal((await submit(500)).status, 503);
  f.state.loseCreateResponse = false;
  now = cutoff;

  const change = await submit(500);
  assert.equal(change.status, 409);
  const body = (await change.json()) as { replacementOrderId: string };
  const nextId = body.replacementOrderId;
  assert.match(nextId, /^[A-Za-z0-9_-]{32}$/);
  assert.notEqual(nextId, orderId);
  const nextCookie = change.headers.get("Set-Cookie")!.split(";")[0];
  assert.ok(nextCookie.startsWith(`__Host-dayboard-order-${nextId}=`));
  const retry = await submit(900);
  assert.equal(retry.status, 409);
  assert.deepEqual(await retry.json(), body);
  assert.equal(retry.headers.get("Set-Cookie"), change.headers.get("Set-Cookie"));
  assert.equal(f.creates, 1);

  const payload = { orderId: nextId, source, quotedAmount: 900 };
  assert.equal((await f.call("/v1/checkout", "POST", cookie, payload)).status, 401);
  const confirm = () => f.call("/v1/checkout", "POST", nextCookie, payload);
  const result = await confirm();
  assert.equal(result.status, 200);
  assert.deepEqual(await (await confirm()).json(), await result.json());
  assert.deepEqual(f.createKeys, [`dayboard-checkout-${orderId}`, `dayboard-checkout-${nextId}`]);
  assert.deepEqual(f.createParams[1].line_items, [{ price: "price_REGULAR", quantity: 1 }]);
  assert.deepEqual(f.createParams[1].metadata, { order_id: nextId, source });
});

test("each configured price must have the advertised Stripe unit amount", async (t) => {
  const cutoff = Date.UTC(2027, 0, 1, 7, 59);
  for (const now of [cutoff - 1, cutoff]) {
    t.mock.method(Date, "now", () => now);
    const f = setup();
    f.env.REGULAR_PRICE_ID = "price_REGULAR";
    const { cookie, orderId, quotedAmount } = await f.quote();
    for (const amount of [1900, null, now < cutoff ? 900 : 500]) {
      f.state.priceAmount = amount;
      const res = await f.call("/v1/checkout", "POST", cookie, { orderId, quotedAmount });
      assert.equal(res.status, 503);
      assert.deepEqual(await res.json(), { error: "price_configuration_invalid" });
    }
    assert.equal(f.creates, 0);
  }
});

test("a paid session carrying any other price mints no key", async () => {
  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  await f.order();
  f.state.linePriceId = "price_OTHER";
  assert.equal((await f.signed("checkout.session.completed", "evt_other_price")).status, 503);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
});

test("a malformed or duplicate regular price ID is a configuration error", async () => {
  for (const value of ["nope", "price_TEST"]) {
    const f = setup();
    f.env.REGULAR_PRICE_ID = value;
    assert.notEqual((await f.call("/buy")).status, 200, value);
  }
});

test("checkout keeps where the buyer clicked Get DayBoard Pro, and only a clean tag", async () => {
  const f = setup();
  await f.order();
  assert.deepEqual(f.createParams[0].metadata, { order_id: f.createParams[0].client_reference_id });
  // Stripe's page asks nothing extra: "How did you find DayBoard?" is on the receipt.
  assert.equal("custom_fields" in f.createParams[0], false);
  assert.equal(f.createParams[0].cancel_url, `${origin}/buy`);

  const buy = await f.call("/buy?from=download-page");
  const html = await buy.text();
  assert.match(
    html,
    /<button id="buy" type="button" data-order-id="[A-Za-z0-9_-]{32}" data-quoted-amount="500" data-source="download-page">/,
  );
  const orderId = html.match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1];
  const cookie = buy.headers.get("Set-Cookie")!.split(";")[0];
  for (const body of [
    { orderId, source: "Download Page" },
    { orderId, source: "x".repeat(33) },
    { orderId, source: 7 },
    { orderId, source: "download-page", campaign: "x" },
  ])
    assert.equal((await f.call("/v1/checkout", "POST", cookie, body)).status, 400);
  assert.equal(f.createParams.length, 1);
  const tagged = await f.call("/v1/checkout", "POST", cookie, {
    orderId,
    quotedAmount: 500,
    source: "download-page",
  });
  assert.equal(tagged.status, 200);
  assert.deepEqual(f.createParams[1].metadata, { order_id: orderId, source: "download-page" });
  assert.equal(f.createParams[1].cancel_url, `${origin}/buy?from=download-page`);
  // The claim route still takes nothing but the order ID.
  assert.equal(
    (await f.call("/v1/checkout/claim", "POST", cookie, { orderId, source: "download-page" }))
      .status,
    400,
  );

  for (const from of ["%3Cscript%3E", "Download", "a%22b", ""])
    assert.doesNotMatch(await (await f.call(`/buy?from=${from}`)).text(), /data-source=/);

  // The served buy script sends the tag only when the page carries one.
  for (const dataset of [{ orderId }, { orderId, source: "download-page" }]) {
    const button: Record<string, unknown> = { dataset: { ...dataset, quotedAmount: "500" } };
    let sent: unknown;
    new Function("document", "fetch", "location", buyScript)(
      { getElementById: (id: string) => (id === "buy" ? button : {}) },
      async (_url: string, init: { body: string }) => {
        sent = JSON.parse(init.body);
        return new Response(JSON.stringify({ url: "https://checkout.stripe.com/x" }));
      },
      { assign() {} },
    );
    await (button.onclick as () => Promise<void>)();
    assert.deepEqual(sent, { ...dataset, quotedAmount: 500 });
  }
});

test("a buy link that quoted the current price opens Stripe without a second press", async (t) => {
  const f = setup();
  f.env.REGULAR_PRICE_ID = "price_REGULAR";
  const cutoff = Date.UTC(2027, 0, 1, 7, 59);
  let now = cutoff - 1;
  t.mock.method(Date, "now", () => now);
  const auto = async (path: string) => / data-auto="1">/.test(await (await f.call(path)).text());

  // Only the exact price checkout charges right now skips the page's own button.
  assert.equal(await auto("/buy?from=app-sidebar&quoted=500"), true);
  assert.equal(await auto("/buy?quoted=500"), true);
  for (const quoted of ["900", "5", "0500x", "5e2", "-500", "500.0", "", "12345678"])
    assert.equal(await auto(`/buy?from=pricing&quoted=${quoted}`), false, quoted);
  assert.equal(await auto("/buy?from=pricing"), false);
  now = cutoff;
  assert.equal(await auto("/buy?from=app-sidebar&quoted=900"), true);
  // An older app or a page loaded before the cutoff still says $5: show the page and its price.
  assert.equal(await auto("/buy?from=app-sidebar&quoted=500"), false);
  now = cutoff - 1;

  // Search engines are told not to index these pages, so they don't run the script either.
  const buy = await f.call("/buy?from=pricing&quoted=500");
  assert.equal(buy.headers.get("X-Robots-Tag"), "noindex");
  const html = await buy.text();
  const orderId = html.match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1];
  const cookie = buy.headers.get("Set-Cookie")!.split(";")[0];

  // Runs the served script as a browser would on arrival, and reports what it sent.
  type Visit = {
    auto?: string;
    navigation?: string;
    visited?: boolean;
    webdriver?: boolean;
    visibility?: string;
    storageBlocked?: boolean;
  };
  async function arrive({
    auto: flag = "1",
    navigation = "navigate",
    visited = false,
    webdriver = false,
    visibility = "visible",
    storageBlocked = false,
  }: Visit = {}) {
    const stored = new Map<string, string>(visited ? [["dayboard-buy-auto", "1"]] : []);
    const button: Record<string, unknown> = {
      dataset: { orderId, source: "pricing", quotedAmount: "500", ...(flag ? { auto: flag } : {}) },
      disabled: false,
    };
    const message = { textContent: "" };
    const listeners: Record<string, (event: { persisted: boolean }) => void> = {};
    const sent: unknown[] = [];
    const redirects: string[] = [];
    new Function(
      "document",
      "fetch",
      "location",
      "performance",
      "sessionStorage",
      "navigator",
      "globalThis",
      buyScript,
    )(
      {
        visibilityState: visibility,
        getElementById: (id: string) => (id === "buy" ? button : message),
      },
      async (url: string, init: RequestInit) => {
        sent.push(JSON.parse(String(init.body)));
        return f.call(url, init.method, cookie, JSON.parse(String(init.body)));
      },
      { assign: (url: string) => redirects.push(url) },
      { getEntriesByType: () => (navigation ? [{ type: navigation }] : []) },
      {
        getItem: (key: string) => {
          if (storageBlocked) throw new Error("storage blocked");
          return stored.get(key) ?? null;
        },
        setItem: (key: string, value: string) => stored.set(key, value),
      },
      { webdriver },
      {
        addEventListener: (name: string, listener: (event: { persisted: boolean }) => void) => {
          listeners[name] = listener;
        },
      },
    );
    // The script starts checkout by itself and nothing awaits it: give it time to finish.
    await new Promise((resolve) => setTimeout(resolve, 30));
    return { button, message, listeners, sent, redirects, stored };
  }

  // The page waits for its button unless this is a first, visible arrival of a real browser.
  for (const visit of [
    { auto: "" },
    { navigation: "back_forward" },
    { navigation: "reload" },
    { navigation: "" },
    { visited: true },
    { webdriver: true },
    { visibility: "hidden" },
    { storageBlocked: true },
  ] satisfies Visit[]) {
    const { sent, button } = await arrive(visit);
    assert.deepEqual(sent, [], JSON.stringify(visit));
    assert.equal(button.disabled, false, JSON.stringify(visit));
  }
  assert.equal(f.creates, 0);

  const first = await arrive();
  assert.deepEqual(first.sent, [{ orderId, source: "pricing", quotedAmount: 500 }]);
  assert.deepEqual(first.redirects, [f.session.url]);
  assert.equal(f.creates, 1);
  assert.equal(first.stored.get("dayboard-buy-auto"), "1");
  // Stripe's "back" link returns to the page itself, never to another automatic checkout.
  assert.equal(f.createParams[0].cancel_url, `${origin}/buy?from=pricing`);

  // Back from Stripe may restore the page as it was left: the button works again.
  assert.equal(first.button.disabled, true);
  first.listeners.pageshow({ persisted: false });
  assert.equal(first.button.disabled, true);
  first.listeners.pageshow({ persisted: true });
  assert.equal(first.button.disabled, false);
  assert.equal(first.message.textContent, "");
});

test("a payment in a different currency than its session mints no key", async () => {
  const f = setup();
  await f.order();
  f.state.chargeCurrency = "eur";
  f.state.paymentCurrency = "usd";
  assert.equal((await f.signed("checkout.session.completed", "evt_mismatch")).status, 503);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
});

test("duplicate concurrent webhook and lost reply mint one key; unauthorized claims fail", async () => {
  const f = setup();
  const cookie = await f.order();
  const responses = await Promise.all([
    f.signed("checkout.session.completed", "evt_one"),
    f.signed("checkout.session.completed", "evt_one"),
  ]);
  assert.deepEqual(
    responses.map((r) => r.status),
    [200, 200],
  );
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 1);
  assert.equal(
    (await f.call("/v1/checkout/claim", "POST", "", undefined, { Origin: origin })).status,
    401,
  );
  assert.equal(
    (
      await f.call("/v1/checkout/claim", "POST", "dayboard_order=" + randomToken(), undefined, {
        Origin: origin,
      })
    ).status,
    401,
  );
  assert.equal((await f.call("/v1/checkout/claim", "POST", cookie)).status, 403);
  const first = await f.call("/v1/checkout/claim", "POST", cookie, undefined, { Origin: origin });
  const second = await f.call("/v1/checkout/claim", "POST", cookie, undefined, { Origin: origin });
  assert.equal(
    ((await first.json()) as { licenseKey: string }).licenseKey,
    ((await second.json()) as { licenseKey: string }).licenseKey,
  );
});

test("full refund before paid is monotonic; partial refund retains access", async () => {
  const f = setup();
  const cookie = await f.order();
  f.state.refund = 3000;
  assert.equal((await f.signed("charge.refunded", "evt_refund", "ch_test_disposable")).status, 200);
  assert.equal((await f.signed("checkout.session.completed", "evt_paid_after_refund")).status, 200);
  assert.equal(
    ((await (await f.call("/v1/checkout/status", "GET", cookie)).json()) as { state: string })
      .state,
    "revoked",
  );
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
  const g = await fulfilled();
  g.state.refund = 1000;
  assert.equal(
    (await g.signed("charge.refunded", "evt_partial", "ch_test_disposable")).status,
    200,
  );
  assert.equal(
    (await g.call("/v1/checkout/claim", "POST", g.cookie, undefined, { Origin: origin })).status,
    200,
  );
  assert.equal(
    (await g.signed("charge.dispute.created", "evt_dispute", "dp_test_disposable")).status,
    200,
  );
  assert.equal(
    (await g.call("/v1/checkout/claim", "POST", g.cookie, undefined, { Origin: origin })).status,
    409,
  );
});

test("activation retries, cap, validation binding, deactivation, revocation", async () => {
  const f = await fulfilled();
  const install1 = crypto.randomUUID(),
    install2 = crypto.randomUUID(),
    install3 = crypto.randomUUID();
  const activate = (installationId: string) =>
    f.call("/v1/licenses/activate", "POST", "", {
      licenseKey: f.licenseKey,
      installationId,
      instanceName: "Test Mac",
    });
  const [a, b] = await Promise.all([activate(install1), activate(install1)]);
  const ar = (await a.json()) as { activated: boolean; created: boolean; instanceId: string };
  const br = (await b.json()) as { activated: boolean; created: boolean; instanceId: string };
  assert.equal(ar.instanceId, br.instanceId);
  assert.equal(Number(ar.created) + Number(br.created), 1);
  assert.equal(
    ((await (await activate(install2)).json()) as { activated: boolean }).activated,
    true,
  );
  assert.equal(
    ((await (await activate(install3)).json()) as { error: string }).error,
    "activation_limit",
  );
  const validation = await f.call("/v1/licenses/validate", "POST", "", {
    licenseKey: f.licenseKey,
    instanceId: ar.instanceId,
  });
  assert.deepEqual(((await validation.json()) as { meta: unknown }).meta, {
    issuer: origin,
    productId: "prod_TEST",
    environment: "test",
  });
  assert.equal(
    (
      (await (
        await f.call("/v1/licenses/deactivate", "POST", "", {
          licenseKey: f.licenseKey,
          instanceId: ar.instanceId,
        })
      ).json()) as { deactivated: boolean }
    ).deactivated,
    true,
  );
  assert.equal(
    (
      (await (
        await f.call("/v1/licenses/deactivate", "POST", "", {
          licenseKey: f.licenseKey,
          instanceId: ar.instanceId,
        })
      ).json()) as { deactivated: boolean }
    ).deactivated,
    true,
  );
  assert.equal(
    ((await (await activate(install3)).json()) as { activated: boolean }).activated,
    true,
  );
  f.state.refund = 3000;
  await f.signed("charge.refunded", "evt_later_refund", "ch_test_disposable");
  assert.equal(
    (
      (await (
        await f.call("/v1/licenses/validate", "POST", "", { licenseKey: f.licenseKey })
      ).json()) as { error: string }
    ).error,
    "revoked",
  );
});

test("transient Stripe failure and SQL rollback retry safely", async () => {
  const f = setup();
  f.state.throwStripe = true;
  const buy = await f.call("/buy");
  const orderId = (await buy.text()).match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1];
  const cookie = buy.headers.get("Set-Cookie")!.split(";")[0];
  const payload = { orderId, quotedAmount: 500 };
  const initial = await f.call("/v1/checkout", "POST", cookie, payload);
  assert.equal(initial.status, 503);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM orders").get()!.n, 1);
  f.state.throwStripe = false;
  assert.equal((await f.call("/v1/checkout", "POST", cookie, payload)).status, 200);
  f.db.failAtBatchStatement = 3;
  assert.equal((await f.signed("checkout.session.completed", "evt_sql_fail")).status, 503);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM payments").get()!.n, 0);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
  f.db.failAtBatchStatement = 0;
  assert.equal((await f.signed("checkout.session.completed", "evt_sql_fail")).status, 200);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 1);
});

test("different installations racing respect the configured cap", async () => {
  const f = await fulfilled();
  const attempts = await Promise.all(
    Array.from({ length: 5 }, () =>
      f.call("/v1/licenses/activate", "POST", "", {
        licenseKey: f.licenseKey,
        installationId: crypto.randomUUID(),
        instanceName: "Disposable Mac",
      }),
    ),
  );
  const outcomes = await Promise.all(
    attempts.map((response) => response.json() as Promise<{ activated: boolean }>),
  );
  assert.equal(outcomes.filter((result) => result.activated).length, 2);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM activations").get()!.n, 2);
});

test("origin checks, bounded bodies, and receipt never disclose a key", async () => {
  const f = setup();
  const buy = await f.call("/buy");
  const html = await buy.text();
  assert.equal(buy.headers.get("Cache-Control"), "no-store, max-age=0");
  assert.equal(buy.headers.get("Strict-Transport-Security"), "max-age=31536000; includeSubDomains");
  assert.match(html, /DayBoard/);
  assert.equal(
    (await f.call("/v1/checkout", "POST", "", undefined, { Origin: "https://other.example" }))
      .status,
    403,
  );
  assert.equal(
    (
      await f.call(
        "/v1/checkout",
        "POST",
        "",
        { orderId: html.match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1] },
        { Origin: origin, "Content-Length": "9999" },
      )
    ).status,
    400,
  );
  assert.equal(
    (
      await f.call(
        "/v1/checkout/status?order=" + html.match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1],
      )
    ).status,
    401,
  );
  assert.equal((await f.call("/receipt")).headers.get("Referrer-Policy"), "no-referrer");
  assert.doesNotMatch(await (await f.call("/receipt")).text(), /DAYB_[A-Za-z0-9_-]{43}/);
});

test("restricted Stripe keys match mode and unpaid completion waits for async success", async () => {
  const f = setup();
  f.env.STRIPE_SECRET_KEY = "rk_test_disposable_only";
  const cookie = await f.order();
  f.state.paid = false;
  assert.equal((await f.signed("checkout.session.completed", "evt_pending")).status, 200);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
  assert.equal(
    ((await (await f.call("/v1/checkout/status", "GET", cookie)).json()) as { state: string })
      .state,
    "pending",
  );
  f.state.paid = true;
  assert.equal(
    (await f.signed("checkout.session.async_payment_succeeded", "evt_async_paid")).status,
    200,
  );
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 1);
});

test("webhook API outage is retried and async failure stays non-entitled", async () => {
  const f = setup();
  const cookie = await f.order();
  f.state.throwStripe = true;
  assert.equal((await f.signed("checkout.session.completed", "evt_api_retry")).status, 503);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
  f.state.throwStripe = false;
  assert.equal((await f.signed("checkout.session.completed", "evt_api_retry")).status, 200);
  const g = setup();
  const gcookie = await g.order();
  g.state.paid = false;
  assert.equal((await g.signed("checkout.session.async_payment_failed", "evt_failed")).status, 200);
  assert.equal(
    ((await (await g.call("/v1/checkout/status", "GET", gcookie)).json()) as { state: string })
      .state,
    "failed",
  );
  assert.equal(g.db.sql.prepare("SELECT COUNT(*) n FROM licenses").get()!.n, 0);
  assert.equal((await f.call("/v1/checkout/status", "GET", cookie)).status, 200);
});

test("issued license remains bound to original product and environment", async () => {
  const f = await fulfilled();
  f.env.PRODUCT_ID = "prod_OTHER";
  const response = await f.call("/v1/licenses/validate", "POST", "", { licenseKey: f.licenseKey });
  assert.equal(((await response.json()) as { error: string }).error, "invalid_license");
  assert.equal(
    (await f.call("/v1/checkout/claim", "POST", f.cookie, undefined, { Origin: origin })).status,
    409,
  );
});

test("two checkout tabs keep independent claim cookies and receipt selectors", async () => {
  const f = setup();
  const [page1, page2] = await Promise.all([f.call("/buy"), f.call("/buy")]);
  const [html1, html2] = await Promise.all([page1.text(), page2.text()]);
  const id1 = html1.match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1];
  const id2 = html2.match(/data-order-id="([A-Za-z0-9_-]{32})"/)![1];
  const cookie1 = page1.headers.get("Set-Cookie")!.split(";")[0];
  const cookie2 = page2.headers.get("Set-Cookie")!.split(";")[0];
  assert.notEqual(id1, id2);
  assert.notEqual(cookie1.split("=")[0], cookie2.split("=")[0]);
  const bothCookies = `${cookie1}; ${cookie2}`;
  const [checkout1, checkout2] = await Promise.all([
    f.call("/v1/checkout", "POST", bothCookies, { orderId: id1, quotedAmount: 500 }),
    f.call("/v1/checkout", "POST", bothCookies, { orderId: id2, quotedAmount: 500 }),
  ]);
  assert.deepEqual([checkout1.status, checkout2.status], [200, 200]);
  assert.equal(f.creates, 2);
  const session1 = [...f.sessions.values()].find((item) => item.client_reference_id === id1)!;
  assert.equal(
    (await f.signed("checkout.session.completed", "evt_first_tab", session1.id)).status,
    200,
  );
  const status1 = await f.call(`/v1/checkout/status?order=${id1}`, "GET", bothCookies);
  const status2 = await f.call(`/v1/checkout/status?order=${id2}`, "GET", bothCookies);
  assert.equal(((await status1.json()) as { state: string }).state, "ready");
  assert.equal(((await status2.json()) as { state: string }).state, "pending");
  assert.equal((await f.call(`/v1/checkout/status?order=${id1}`, "GET", cookie2)).status, 401);
  assert.equal((await f.call("/v1/checkout/claim", "POST", cookie2, { orderId: id1 })).status, 401);
  assert.equal(
    (await f.call("/v1/checkout/claim", "POST", bothCookies, { orderId: id1 })).status,
    200,
  );
  assert.equal(
    (await f.call("/v1/checkout/claim", "POST", bothCookies, { orderId: id2 })).status,
    409,
  );
});

test("lost checkout response reuses order and Session", async () => {
  const f = setup();
  const first = await f.newOrder();
  assert.equal(f.creates, 1);
  const second = await f.call("/v1/checkout", "POST", first.cookie, { orderId: first.orderId });
  assert.equal(second.status, 200);
  assert.equal(
    ((await first.response.json()) as { url: string }).url,
    ((await second.json()) as { url: string }).url,
  );
  assert.equal(f.creates, 1);
  assert.equal(f.db.sql.prepare("SELECT COUNT(*) n FROM orders").get()!.n, 1);
});

test("failed and expired receipts link to a fresh checkout while old orders remain accessible", async () => {
  const f = setup();
  const failed = await f.newOrder();
  f.state.paid = false;
  assert.equal(
    (await f.signed("checkout.session.async_payment_failed", "evt_first_failed")).status,
    200,
  );
  assert.equal(
    (
      (await (
        await f.call(`/v1/checkout/status?order=${failed.orderId}`, "GET", failed.cookie)
      ).json()) as { state: string }
    ).state,
    "failed",
  );
  const receipt = await f.call(`/receipt?order=${failed.orderId}`);
  assert.match(await receipt.text(), /id="retry" href="\/buy"/);
  const retry = await f.newOrder();
  assert.notEqual(retry.orderId, failed.orderId);
  assert.equal(f.creates, 2);
  assert.equal(
    (
      (await (
        await f.call(`/v1/checkout/status?order=${failed.orderId}`, "GET", failed.cookie)
      ).json()) as { state: string }
    ).state,
    "failed",
  );
  const expiring = f.sessions.get("cs_test_disposable_2")!;
  expiring.status = "expired";
  const old = await f.call("/v1/checkout", "POST", retry.cookie, { orderId: retry.orderId });
  assert.equal(
    ((await old.json()) as { url: string }).url,
    `${origin}/receipt?order=${retry.orderId}`,
  );
  assert.equal(
    (
      (await (
        await f.call(`/v1/checkout/status?order=${retry.orderId}`, "GET", retry.cookie)
      ).json()) as { state: string }
    ).state,
    "failed",
  );
  const afterExpiry = await f.newOrder();
  assert.notEqual(afterExpiry.orderId, retry.orderId);
  assert.equal(f.creates, 3);
});

test("paid and comp licenses share the cap but keep separate revocation", async () => {
  const f = await fulfilled();
  const admin = (path: string, body: unknown) =>
    f.call(path, "POST", "", body, { Authorization: `Bearer ${adminToken}` });
  const issued = await admin("/v1/admin/comp-licenses", { label: "beta tester 1" });
  assert.equal(issued.status, 201);
  const comp = (await issued.json()) as { licenseId: string; licenseKey: string };
  const paidId = String(
    f.db.sql
      .prepare("SELECT id FROM licenses WHERE id NOT IN (SELECT license_id FROM comp_licenses)")
      .get()!.id,
  );
  // The admin route revokes only comp licenses. Paid ones follow Stripe refunds and disputes.
  assert.equal((await admin("/v1/admin/comp-licenses/revoke", { licenseId: paidId })).status, 404);
  const outcomes = async (licenseKey: string) => {
    const results = [];
    for (let i = 0; i < 3; i++) {
      const response = await f.call("/v1/licenses/activate", "POST", "", {
        licenseKey,
        installationId: crypto.randomUUID(),
        instanceName: "Test Mac",
      });
      results.push(((await response.json()) as { error?: string }).error ?? "activated");
    }
    return results;
  };
  assert.deepEqual(await outcomes(f.licenseKey), ["activated", "activated", "activation_limit"]);
  assert.deepEqual(await outcomes(comp.licenseKey), ["activated", "activated", "activation_limit"]);
  const validate = async (licenseKey: string) =>
    (await (await f.call("/v1/licenses/validate", "POST", "", { licenseKey })).json()) as {
      valid: boolean;
      error?: string;
    };
  // A refund revokes the paid key only.
  f.state.refund = 3000;
  assert.equal(
    (await f.signed("charge.refunded", "evt_mixed_refund", "ch_test_disposable")).status,
    200,
  );
  assert.deepEqual(await validate(f.licenseKey), { valid: false, error: "revoked" });
  assert.equal((await validate(comp.licenseKey)).valid, true);
  // Revoking the comp key gives the same answer and leaves the paid tombstone's reason alone.
  assert.equal(
    (await admin("/v1/admin/comp-licenses/revoke", { licenseId: comp.licenseId })).status,
    200,
  );
  assert.deepEqual(await validate(comp.licenseKey), { valid: false, error: "revoked" });
  assert.deepEqual(
    f.db.sql
      .prepare("SELECT payment_intent_id, reason FROM payments ORDER BY payment_intent_id")
      .all()
      .map((row) => [row.payment_intent_id, row.reason]),
    [
      [`comp_${comp.licenseId}`, "comp_revoked"],
      ["pi_test_disposable", "full_refund"],
    ],
  );
});

test("served browser scripts parse as JavaScript", () => {
  assert.doesNotThrow(() => new Function(buyScript));
  assert.doesNotThrow(() => new Function(receiptScript));
});

test("a buyer's receipt answer is stored with the day and nothing about the order", async () => {
  const f = await fulfilled();
  const orderId = f.cookie.match(/order-([A-Za-z0-9_-]{32})=/)![1];
  const path = "/v1/checkout/found-via";
  const rows = () =>
    f.db.sql.prepare("SELECT * FROM found_via_answers ORDER BY id").all() as Array<
      Record<string, unknown>
    >;
  const answered = await f.call(path, "POST", f.cookie, {
    orderId,
    choice: "youtube",
    detail: "  a video\nabout   planners ",
  });
  assert.equal(answered.status, 204);
  const [{ day, ...row }] = rows();
  assert.match(String(day), /^\d{4}-\d{2}-\d{2}$/);
  assert.deepEqual(
    { ...row },
    {
      id: 1,
      choice: "youtube",
      detail: "a video about planners",
      app_version: "checkout",
      license_state: "licensed",
    },
  );
  // Both boxes are optional text: an empty or blank one is no detail.
  for (const detail of [undefined, "", "   "])
    assert.equal(
      (await f.call(path, "POST", f.cookie, { orderId, choice: "friend", detail })).status,
      204,
    );
  assert.deepEqual(
    rows().map((r) => r.detail),
    ["a video about planners", null, null, null],
  );
  // The fifth is the last one this minute.
  assert.equal((await f.call(path, "POST", f.cookie, { orderId, choice: "other" })).status, 204);
  assert.equal((await f.call(path, "POST", f.cookie, { orderId, choice: "other" })).status, 429);
  assert.equal(rows().length, 5);
});

test("only a buyer's own receipt can answer, and only with a valid answer", async () => {
  const path = "/v1/checkout/found-via";
  const f = setup();
  const { cookie, orderId } = await f.newOrder();
  const good = { orderId, choice: "search" };
  // Not paid yet.
  assert.equal((await f.call(path, "POST", cookie, good)).status, 409);
  assert.equal((await f.signed("checkout.session.completed", "evt_paid")).status, 200);
  const from = (n: number) => ({ "CF-Connecting-IP": `198.51.100.${n}` });
  assert.equal((await f.call(path, "POST", "", good, from(1))).status, 401);
  assert.equal(
    (await f.call(path, "POST", cookie, { ...good, orderId: "A".repeat(32) }, from(2))).status,
    401,
  );
  assert.equal(
    (await f.call(path, "POST", cookie, good, { ...from(3), Origin: "https://evil.example" }))
      .status,
    403,
  );
  assert.equal((await f.call(path, "GET", cookie)).status, 404);
  for (const [i, body] of [
    { orderId },
    { ...good, choice: "tiktok" },
    { ...good, detail: 5 },
    { ...good, detail: "x".repeat(201) },
    { ...good, email: "someone@example.com" },
    { ...good, orderId: "short" },
    [good],
  ].entries())
    assert.equal(
      (await f.call(path, "POST", cookie, body, from(10 + i))).status,
      400,
      JSON.stringify(body),
    );
  const count = () => f.db.sql.prepare("SELECT COUNT(*) n FROM found_via_answers").get()!.n;
  assert.equal(count(), 0);
  // The longest answer fits, in any script.
  const long = { ...good, detail: "漢".repeat(200) };
  assert.equal((await f.call(path, "POST", cookie, long, from(30))).status, 204);
  assert.equal(count(), 1);
  // A refunded or disputed order can't answer any more.
  f.db.sql.exec("UPDATE orders SET state='revoked'");
  assert.equal((await f.call(path, "POST", cookie, good, from(31))).status, 409);
  assert.equal(count(), 1);
});

const supportLink = /<a href="mailto:support@getdayboard\.com">support@getdayboard\.com<\/a>/;

// Runs the served receipt script against a minimal page: the claim succeeds, then the buyer
// clicks Copy license. `clipboard` is what navigator.clipboard.writeText does in that browser.
async function receiptCopy(clipboard: () => Promise<void>, execCommand: () => boolean) {
  const order = "A".repeat(32);
  const ids = [
    "title",
    "message",
    "wait",
    "license",
    "key",
    "copy",
    "copied",
    "emailed",
    "found",
    "found-status",
  ];
  const nodes = Object.fromEntries(
    ids.map((id) => [id, { id, textContent: "", hidden: true } as Record<string, unknown>]),
  );
  nodes.download = { id: "download" };
  nodes.message.textContent = "Your payment may take a moment to confirm.";
  let selected: unknown = null;
  const page = {
    title: "",
    getElementById: (id: string) => nodes[id],
    createRange: () => ({ selectNodeContents: (node: unknown) => (selected = node) }),
    execCommand,
  };
  const fetched = async (url: string) =>
    new Response(
      JSON.stringify(
        url.startsWith("/v1/checkout/status")
          ? { state: "ready" }
          : { licenseKey: "DAYB_fixture", email: "sent" },
      ),
    );
  new Function("document", "location", "fetch", "navigator", "getSelection", receiptScript)(
    page,
    { href: `${origin}/receipt?order=${order}` },
    fetched,
    { clipboard: { writeText: clipboard } },
    () => ({ removeAllRanges() {}, addRange() {} }),
  );
  for (let turn = 0; turn < 20 && nodes.license.hidden; turn++)
    await new Promise((resolve) => setImmediate(resolve));
  assert.equal(nodes.license.hidden, false);
  assert.equal(nodes.wait.hidden, true);
  await (nodes.copy.onclick as () => Promise<void>)();
  return { nodes, selected: () => selected };
}

test("a blocked copy selects the key and says so beside the buttons, not in the status line", async () => {
  const blocked = await receiptCopy(
    () => Promise.reject(new Error("blocked")),
    () => false,
  );
  assert.equal(
    blocked.nodes.copied.textContent,
    "This browser blocked copying. Your key is selected: press ⌘C to copy it, or use Download license.",
  );
  assert.equal(blocked.selected(), blocked.nodes.key);
  // The status line above the key keeps the order's state; the old message pointed "above".
  assert.equal(blocked.nodes.message.textContent, "Payment confirmed. Your license key is below.");
  assert.doesNotMatch(receiptScript, /Copy is unavailable|license above/);

  // The older copy command still works where the Clipboard API is refused.
  const legacy = await receiptCopy(
    () => Promise.reject(new Error("blocked")),
    () => true,
  );
  assert.equal(legacy.nodes.copied.textContent, "License copied.");

  const copiedKeys: string[] = [];
  const allowed = await receiptCopy(
    async (...args: unknown[]) => void copiedKeys.push(String(args[0])),
    () => false,
  );
  assert.deepEqual(copiedKeys, ["DAYB_fixture"]);
  assert.equal(allowed.nodes.copied.textContent, "License copied.");
  assert.equal(allowed.nodes.copy.textContent, "Copied");
  assert.equal(allowed.selected(), null);

  const html = await (await setup().call("/receipt")).text();
  assert.match(
    html,
    /Download license<\/button><\/div><p id="copied" role="status" aria-live="polite"><\/p>/,
  );
});

// Runs the served receipt script for a paid order and submits the question with `reply` as the
// service's answer. `stored` stands in for the browser's localStorage.
async function receiptQuestion(reply: () => Promise<Response>, stored = new Map<string, string>()) {
  const order = "A".repeat(32);
  interface FakeNode {
    textContent: string;
    hidden: boolean;
    focus(): void;
    onsubmit?: (event: { preventDefault(): void }) => Promise<void>;
  }
  const nodes: Record<string, FakeNode> = {};
  const node = (id: string) => (nodes[id] ??= { textContent: "", hidden: true, focus() {} });
  const send = { disabled: false };
  Object.assign(node("found"), {
    hidden: false,
    elements: { choice: { value: "youtube" }, detail: { value: " a video " } },
    querySelector: () => send,
  });
  const posts: Array<{ url: string; body: unknown }> = [];
  new Function("document", "location", "fetch", "localStorage", receiptScript)(
    { title: "", getElementById: node },
    { href: `${origin}/receipt?order=${order}` },
    async (url: string, init: { body: string }) => {
      if (url.startsWith("/v1/checkout/status")) return Response.json({ state: "ready" });
      if (url === "/v1/checkout/claim") return Response.json({ licenseKey: "DAYB_fixture" });
      posts.push({ url, body: JSON.parse(init.body) });
      return reply();
    },
    {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => void stored.set(key, value),
    },
  );
  const submit = () => nodes.found.onsubmit!({ preventDefault() {} });
  return { nodes, send, posts, stored, submit, order };
}

test("the receipt asks once per order, and a failed answer can be sent again", async () => {
  let status = 503;
  const reply = async () => new Response(null, { status });
  const first = await receiptQuestion(reply);
  await first.submit();
  assert.equal(first.nodes.found.hidden, false);
  assert.equal(first.send.disabled, false);
  assert.match(first.nodes["found-status"].textContent, /couldn't be sent/);
  assert.equal(first.stored.size, 0);

  status = 204;
  await first.submit();
  assert.deepEqual(first.posts.at(-1), {
    url: "/v1/checkout/found-via",
    body: { orderId: first.order, choice: "youtube", detail: " a video " },
  });
  assert.equal(first.nodes.found.hidden, true);
  assert.equal(first.nodes["found-status"].textContent, "Thanks for telling us.");

  const reload = await receiptQuestion(reply, first.stored);
  assert.equal(reload.nodes.found.hidden, true);
});

test("the receipt asks how buyers found DayBoard after the key and its steps", async () => {
  const html = await (await setup().call("/receipt")).text();
  const panel = html.slice(html.indexOf('<div id="license"'));
  const form = panel.slice(panel.indexOf('<form id="found"'), panel.indexOf("</form>"));
  assert.ok(panel.indexOf('id="key"') < panel.indexOf('<form id="found"'));
  assert.ok(panel.indexOf("Activate DayBoard Pro") < panel.indexOf('<form id="found"'));
  assert.match(form, /<legend>How did you find DayBoard\? \(optional\)<\/legend>/);
  assert.deepEqual(
    [...form.matchAll(/type="radio" name="choice" value="([a-z]+)" required> ([^<]+)</g)].map(
      ([, value, label]) => ({ value, label }),
    ),
    FOUND_VIA_CHOICES.map(({ value, label }) => ({ value, label })),
  );
  assert.match(form, /name="detail"[^>]* maxlength="200"/);
  assert.match(form, /href="https:\/\/getdayboard\.com\/privacy#found-via-receipt"/);
});

test("the buy page says tax may be added, and phones see the payment card first", async () => {
  const html = await (await setup().call("/buy")).text();
  assert.match(
    html,
    /<b>\$5<\/b><\/p><p class="tax">Plus tax where it applies\.<\/p><button id="buy"/,
  );
  const phone = html.slice(html.indexOf("@media (max-width:860px)"));
  assert.match(phone, /\.card\{position:static;order:-1;/);
});

test("pages take their typeface and icon from this Worker and nothing from other origins", async () => {
  const f = setup();
  for (const path of ["/buy", "/receipt"]) {
    const page = await f.call(path);
    assert.match(
      page.headers.get("Content-Security-Policy")!,
      /^default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; font-src 'self'; img-src 'self'; connect-src 'self';/,
    );
    const html = await page.text();
    assert.match(html, /src:url\("\/fonts\/hanken-grotesk\.woff2"\) format\("woff2"\)/);
    assert.match(html, /<img src="\/icon\.png" alt="" width="34" height="34">DayBoard<\/a>/);
    assert.doesNotMatch(
      html,
      /url\((?!"\/fonts\/)|@import|<link(?! rel="icon" href="\/icon\.png">)/,
    );
  }
  for (const [path, type, signature] of [
    ["/fonts/hanken-grotesk.woff2", "font/woff2", "wOF2"],
    ["/icon.png", "image/png", "\x89PNG"],
  ] as const) {
    const asset = await f.call(path);
    assert.equal(asset.status, 200, path);
    assert.equal(asset.headers.get("Content-Type"), type);
    assert.equal(asset.headers.get("Cache-Control"), "public, max-age=86400");
    assert.equal(asset.headers.get("X-Content-Type-Options"), "nosniff");
    assert.equal(asset.headers.get("Set-Cookie"), null);
    const body = Buffer.from(await asset.arrayBuffer());
    assert.equal(body.subarray(0, 4).toString("latin1"), signature);
    // The same bytes the website serves.
    const source = path === "/icon.png" ? "website/assets/icon-96.png" : `website/assets${path}`;
    assert.ok(body.equals(await readFile(new URL(`../../${source}`, import.meta.url))), path);
  }
  assert.equal((await f.call("/fonts/other.woff2")).status, 404);
});

test("buy page states the offer, terms and support before checkout", async () => {
  const f = setup();
  f.env.ACTIVATION_LIMIT = "3";
  f.env.SITE_ORIGIN = "https://site.example.test";
  const buy = await f.call("/buy");
  assert.equal(buy.status, 200);
  const html = await buy.text();
  const beforeCheckout = html.slice(0, html.indexOf('id="buy"'));
  for (const copy of [
    /\$5 once \(launch price\)/,
    /The launch price ends December 31, 2026 at 11:59 PM PST\. After that, DayBoard Pro is \$9\./,
    /Unlocks DayBoard's AI features\./,
    /Use on up to 3 Macs/,
    /14-day refunds\./,
    /href="https:\/\/site\.example\.test\/pricing"/,
    /href="https:\/\/site\.example\.test\/refund"/,
    supportLink,
  ])
    assert.match(beforeCheckout, copy);
  assert.match(
    buy.headers.get("Content-Security-Policy")!,
    /default-src 'none'; script-src 'self';/,
  );
  assert.doesNotMatch(html, /\son[a-z]+=|<script>|https?:\/\/(?!site\.example\.test\/)/);
});

test("page links use the configured website, fall back to the public one, and stay escaped", async () => {
  const f = setup();
  for (const [site, expected] of [
    [undefined, "https://getdayboard.com"],
    ["http://site.example.test", "https://getdayboard.com"],
    ["https://site.example.test/", "https://getdayboard.com"],
    ['https://a"b.example.test', "https://a&#34;b.example.test"],
  ] as const) {
    f.env.SITE_ORIGIN = site;
    const buy = await (await f.call("/buy")).text();
    assert.ok(buy.includes(`href="${expected}/pricing"`), site);
    assert.ok(buy.includes(`href="${expected}/refund"`), site);
    assert.ok((await (await f.call("/receipt")).text()).includes(`href="${expected}/refund"`));
  }
  f.env.ACTIVATION_LIMIT = "1";
  assert.match(await (await f.call("/buy")).text(), /Use on up to 1 Mac<\/strong>/);
});

test("receipt page gives the app's activation steps, the 7-day browser limit and support", async () => {
  const f = setup();
  f.env.ACTIVATION_LIMIT = "3";
  const buy = await f.call("/buy");
  // The page's 7 days is the order cookie's lifetime.
  assert.match(buy.headers.get("Set-Cookie")!, /; Max-Age=604800;/);
  const receipt = await f.call("/receipt");
  const html = await receipt.text();
  for (const copy of [
    /<strong>Copy or download your license key now\.<\/strong> This page works only in this browser, and only for 7 days after you started checkout\./,
    /<button id="copy" type="button">Copy license<\/button>/,
    /<button id="download" class="secondary" type="button">Download license<\/button>/,
    /choose <strong>DayBoard → Settings…<\/strong> \(or press <kbd>⌘,<\/kbd>\)/,
    /Click the <strong>License<\/strong> tab\./,
    /Paste your key into <strong>License key<\/strong>, then click <strong>Activate<\/strong>\./,
    /Use the same key on up to 3 Macs\./,
    /click <strong>Deactivate this device<\/strong>/,
    supportLink,
    /href="https:\/\/getdayboard\.com\/refund"/,
  ])
    assert.match(html, copy);
  assert.match(
    receipt.headers.get("Content-Security-Policy")!,
    /default-src 'none'; script-src 'self';/,
  );
  assert.doesNotMatch(html, /\son[a-z]+=|<script>/);

  // Those labels are the desktop app's own: its menu, Settings tab, field and buttons.
  const app = (path: string) => readFile(new URL(`../../${path}`, import.meta.url), "utf8");
  const [menu, tabs, tab] = await Promise.all([
    app("main/window.ts"),
    app("renderer/settings/settings-view.tsx"),
    app("renderer/settings/license-tab.tsx"),
  ]);
  assert.match(
    menu,
    /label: "DayBoard",\s*submenu:[\s\S]*?label: "Settings…",\s*accelerator: "Command\+,"/,
  );
  assert.match(tabs, /\{ id: "license", title: "License", icon: \w+ \}/);
  assert.match(tab, /<Field label="License key"[\s>]/);
  assert.match(tab, /"Activating…" : "Activate"/);
  assert.match(tab, /"Deactivate this device"/);
});

test("every receipt dead end, buy error and rate-limited buy page points to support", async () => {
  const shown = [...receiptScript.matchAll(/show\('([^']+)','([^']+)'\)/g)];
  for (const heading of ["Order access unavailable", "License unavailable", "Payment incomplete"]) {
    const messages = shown.filter((match) => match[1] === heading).map((match) => match[2]);
    assert.ok(messages.length > 0, heading);
    for (const message of messages) assert.match(message, /email support/i, heading);
  }
  assert.match(receiptScript, /for 7 days\. Email support/);
  assert.match(
    buyScript,
    /Checkout could not open\. Reload this page and try again, or email support\./,
  );

  const f = setup();
  let response = await f.call("/buy");
  for (let attempt = 1; attempt <= 30; attempt++) response = await f.call("/buy");
  assert.equal(response.status, 429);
  assert.equal(response.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(response.headers.get("Set-Cookie"), null);
  const busy = await response.text();
  assert.match(busy, /Too many checkout attempts/);
  assert.match(busy, supportLink);
});
