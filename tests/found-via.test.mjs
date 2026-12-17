import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const { createFoundVia } = await loadTs("main/services/found-via.ts");
const { isFoundViaAnswer, cleanFoundViaDetail, FOUND_VIA_CHOICES } =
  await loadTs("shared/found-via.ts");

const API = "https://api.example.test";

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "dayboard-found-via-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const statePath = join(dir, "found-via.json");
  const requests = [];
  const state = {
    licenseState: "trial",
    now: new Date("2026-12-17T06:30:00Z"),
    reply: () => new Response(null, { status: 204 }),
  };
  const foundVia = createFoundVia({
    apiUrl: API,
    appVersion: "1.3.24",
    statePath,
    licenseState: async () => state.licenseState,
    now: () => state.now,
    fetch: async (url, init) => {
      requests.push({ url, init, body: JSON.parse(init.body) });
      return state.reply();
    },
  });
  const saved = async () => JSON.parse(await readFile(statePath, "utf8"));
  return { foundVia, requests, state, statePath, saved };
}

test("the question waits until the day after the first run, and nothing is sent by asking", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.foundVia.shouldAsk(), false);
  assert.deepEqual(await f.saved(), { firstDay: "2026-12-17", done: null });
  f.state.now = new Date("2026-12-17T23:59:59Z");
  assert.equal(await f.foundVia.shouldAsk(), false);
  f.state.now = new Date("2026-12-18T00:00:01Z");
  assert.equal(await f.foundVia.shouldAsk(), true);
  assert.equal(f.requests.length, 0);
});

test("Send posts only the choice, cleaned detail, version and license state, then never asks again", async (t) => {
  const f = await fixture(t);
  await f.foundVia.shouldAsk();
  f.state.now = new Date("2026-12-19T10:00:00Z");
  assert.equal(await f.foundVia.submit("youtube", "  a video\nabout   planners "), true);
  assert.equal(f.requests.length, 1);
  const [{ url, init, body }] = f.requests;
  assert.equal(url, `${API}/v1/feedback/found-via`);
  assert.equal(init.method, "POST");
  assert.deepEqual(init.headers, { "Content-Type": "application/json" });
  assert.deepEqual(body, {
    choice: "youtube",
    detail: "a video about planners",
    appVersion: "1.3.24",
    licenseState: "trial",
  });
  assert.ok(isFoundViaAnswer(body), "the app's body passes the service's own check");
  assert.deepEqual(await f.saved(), { firstDay: "2026-12-17", done: "answered" });
  assert.equal(await f.foundVia.shouldAsk(), false);
});

test("an empty detail is left out, and an unknown choice is refused before anything is sent", async (t) => {
  const f = await fixture(t);
  assert.equal(await f.foundVia.submit("search", "   "), true);
  assert.deepEqual(Object.keys(f.requests[0].body).sort(), [
    "appVersion",
    "choice",
    "licenseState",
  ]);
  await assert.rejects(f.foundVia.submit("tiktok", ""), /Unknown choice/);
  assert.equal(f.requests.length, 1);
});

test("a failed send keeps the question open", async (t) => {
  const f = await fixture(t);
  await f.foundVia.shouldAsk();
  f.state.now = new Date("2026-12-18T10:00:00Z");
  f.state.reply = () => new Response(null, { status: 503 });
  assert.equal(await f.foundVia.submit("reddit", ""), false);
  f.state.reply = () => {
    throw new Error("offline");
  };
  assert.equal(await f.foundVia.submit("reddit", ""), false);
  assert.equal(await f.foundVia.shouldAsk(), true);
  // A license state the service doesn't know (a preview build's) is never sent.
  f.state.licenseState = "preview";
  f.state.reply = () => new Response(null, { status: 204 });
  const before = f.requests.length;
  assert.equal(await f.foundVia.submit("reddit", ""), false);
  assert.equal(f.requests.length, before);
});

test("Not now ends the question for good without sending", async (t) => {
  const f = await fixture(t);
  await f.foundVia.shouldAsk();
  f.state.now = new Date("2026-12-18T10:00:00Z");
  await f.foundVia.dismiss();
  assert.deepEqual(await f.saved(), { firstDay: "2026-12-17", done: "dismissed" });
  f.state.now = new Date("2027-06-01T10:00:00Z");
  assert.equal(await f.foundVia.shouldAsk(), false);
  assert.equal(f.requests.length, 0);
});

test("a damaged state file starts the wait again instead of asking at once", async (t) => {
  const f = await fixture(t);
  await writeFile(f.statePath, "{not json");
  assert.equal(await f.foundVia.shouldAsk(), false);
  assert.deepEqual(await f.saved(), { firstDay: "2026-12-17", done: null });
});

test("the shared check accepts only the known fields", () => {
  const ok = { choice: "friend", appVersion: "1.3.24", licenseState: "licensed" };
  assert.ok(isFoundViaAnswer(ok));
  assert.ok(isFoundViaAnswer({ ...ok, detail: "my colleague" }));
  assert.equal(isFoundViaAnswer({ ...ok, installId: "x" }), false);
  assert.equal(isFoundViaAnswer({ ...ok, detail: " padded" }), false);
  assert.equal(isFoundViaAnswer({ ...ok, choice: "FRIEND" }), false);
  assert.equal(cleanFoundViaDetail("x".repeat(300)).length, 200);
});

test("only release builds ask, the card sits on Home, and checkout offers the same choices", async () => {
  const [handler, index, home, card, checkout, privacy] = await Promise.all(
    [
      "../main/handlers/usage.ts",
      "../main/index.ts",
      "../renderer/main/home-view.tsx",
      "../renderer/components/found-via-card.tsx",
      "../billing/src/checkout.ts",
      "../website/privacy.html",
    ].map((path) => readFile(new URL(path, import.meta.url), "utf8")),
  );
  const register = handler.slice(handler.indexOf("export function registerFoundVia"));
  assert.match(
    register,
    /!isAppStoreBuild &&\s*process\.env\.DAYBOARD_RELEASE === "1" &&\s*!isLicenseGatingDisabled\(\) &&\s*product\s*\?/,
  );
  assert.match(register, /foundVia && !isDemoMode\(\) \? foundVia : null/);
  assert.match(index, /registerFoundVia\(\);/);
  assert.match(home, /<TrialReminder \/>\s*<FoundViaCard now=\{now\} \/>/);
  assert.match(card, /privacy\.html#found-via/);
  assert.match(privacy, /<li id="found-via">/);
  for (const { value, label } of FOUND_VIA_CHOICES)
    assert.ok(
      checkout.includes(`{ label: "${label}", value: "${value}" }`),
      `checkout offers ${value}`,
    );
});
