import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import type Stripe from "stripe";
import type { Env } from "../src/config.ts";
import { randomToken } from "../src/crypto.ts";
import { FOUND_VIA_RETENTION_DAYS } from "../src/found-via.ts";
import { createWorker } from "../src/index.ts";
import { LocalDb } from "./local-db.ts";

const origin = "https://billing.example.test";
const path = "/v1/feedback/found-via";
const NOW = Date.UTC(2026, 11, 17, 6, 30);
const DAY_MS = 24 * 60 * 60 * 1000;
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
    ACTIVATION_LIMIT: "3",
    STRIPE_SECRET_KEY: "sk_test_disposable_only",
    STRIPE_WEBHOOK_SECRET: "whsec_disposable_only",
    ENCRYPTION_KEY: randomToken(),
    HASH_SECRET: randomToken(),
  };
  // An answer never involves Stripe, so any use of the client fails the test.
  const worker = createWorker(
    () =>
      new Proxy({} as Stripe, {
        get() {
          throw new Error("Stripe must not be used for answers");
        },
      }),
  );
  const send = (body: unknown, init: { method?: string; ip?: string } = {}) =>
    worker.fetch(
      new Request(origin + path, {
        method: init.method ?? "POST",
        headers: {
          "CF-Connecting-IP": init.ip ?? "198.51.100.9",
          "Content-Type": "application/json",
        },
        body:
          init.method === "GET"
            ? undefined
            : typeof body === "string"
              ? body
              : JSON.stringify(body),
      }),
      env,
    );
  const rows = () =>
    db.sql
      .prepare("SELECT * FROM found_via_answers ORDER BY id")
      .all()
      .map((row) => ({ ...row })) as Array<Record<string, unknown>>;
  return { db, send, rows };
}

const answer = (overrides: Record<string, unknown> = {}) => ({
  choice: "youtube",
  appVersion: "1.3.24",
  licenseState: "trial",
  ...overrides,
});

test("an answer stores the choice, detail, version, state and day only, and answers 204", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = setup();
  const response = await f.send(answer({ detail: "A video about day planners" }));
  assert.equal(response.status, 204);
  assert.equal(await response.text(), "");
  assert.deepEqual(f.rows(), [
    {
      id: 1,
      day: "2026-12-17",
      choice: "youtube",
      detail: "A video about day planners",
      app_version: "1.3.24",
      license_state: "trial",
    },
  ]);
  // The only other write is the rate-limit bucket, a keyed hash rather than the address.
  const buckets = f.db.sql.prepare("SELECT bucket FROM rate_limits").all() as Array<{
    bucket: string;
  }>;
  assert.equal(buckets.length, 1);
  assert.doesNotMatch(buckets[0].bucket, /198\.51\.100\.9/);
});

test("the detail is optional, and the summary view counts by choice", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = setup();
  assert.equal((await f.send(answer({ choice: "search" }))).status, 204);
  assert.equal((await f.send(answer({ choice: "search", licenseState: "licensed" }))).status, 204);
  assert.equal((await f.send(answer({ detail: "a channel" }))).status, 204);
  assert.equal(f.rows()[0].detail, null);
  assert.deepEqual(
    f.db.sql
      .prepare("SELECT * FROM found_via_summary")
      .all()
      .map((row) => ({ ...row })),
    [
      { choice: "search", answers: 2, pro: 1, with_detail: 0 },
      { choice: "youtube", answers: 1, pro: 0, with_detail: 1 },
    ],
  );
});

test("anything but a valid answer is refused and stores nothing", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = setup();
  const bad: unknown[] = [
    answer({ choice: "tiktok" }),
    answer({ detail: "" }),
    answer({ detail: "  padded  " }),
    answer({ detail: "two\nlines" }),
    answer({ detail: "x".repeat(201) }),
    answer({ detail: 5 }),
    answer({ appVersion: "latest" }),
    answer({ licenseState: "pro" }),
    answer({ installId: "8b1f6c0e-4f6a-4d0b-9d3e-1f2a3b4c5d6e" }),
    answer({ email: "someone@example.com" }),
    [answer()],
    "not json",
  ];
  for (const [i, body] of bad.entries()) {
    const response = await f.send(body, { ip: `198.51.100.${i + 1}` });
    assert.equal(response.status, 400, JSON.stringify(body));
  }
  assert.equal((await f.send(answer(), { method: "GET" })).status, 405);
  assert.equal(f.rows().length, 0);
});

test("one address can send only a few answers a minute", async (t) => {
  t.mock.method(Date, "now", () => NOW);
  const f = setup();
  for (let i = 0; i < 5; i += 1) assert.equal((await f.send(answer())).status, 204);
  assert.equal((await f.send(answer())).status, 429);
  assert.equal(f.rows().length, 5);
});

test("answers older than the retention window are deleted by the next answer", async (t) => {
  let now = NOW;
  t.mock.method(Date, "now", () => now);
  const f = setup();
  await f.send(answer({ choice: "reddit" }));
  now += (FOUND_VIA_RETENTION_DAYS + 1) * DAY_MS;
  await f.send(answer({ choice: "friend" }));
  assert.deepEqual(
    f.rows().map((row) => row.choice),
    ["friend"],
  );
});
