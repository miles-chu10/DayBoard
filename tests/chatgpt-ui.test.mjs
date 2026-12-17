import assert from "node:assert/strict";
import test from "node:test";
import { build } from "esbuild";

const { outputFiles } = await build({
  entryPoints: ["renderer/lib/chatgpt-usage.ts"],
  bundle: true,
  write: false,
  format: "esm",
});
const ui = await import(
  `data:text/javascript;base64,${Buffer.from(outputFiles[0].text).toString("base64")}`
);

const connected = { status: "connected", sharing: true, activeProfileId: "fixture-a" };

test("the plan is active only for an available, selected ChatGPT route", () => {
  assert.equal(ui.usesChatGPTPlan("chatgpt", true, connected), true);
  assert.equal(ui.usesChatGPTPlan("chatgpt", false, connected), false);
  assert.equal(ui.usesChatGPTPlan("codex", true, connected), false);
  assert.equal(ui.usesChatGPTPlan("chatgpt", true, { ...connected, sharing: false }), false);
  assert.equal(
    ui.usesChatGPTPlan("chatgpt", true, { ...connected, status: "reauth-required" }),
    false,
  );
});

test("first-use confirmation follows the account and requires eligible plan usage", () => {
  assert.equal(
    ui.planWelcomeProfile(connected, () => false),
    "fixture-a",
  );
  const acknowledged = (id) => id === "fixture-a";
  assert.equal(ui.planWelcomeProfile(connected, acknowledged), undefined);
  assert.equal(
    ui.planWelcomeProfile({ ...connected, activeProfileId: "fixture-b" }, acknowledged),
    "fixture-b",
  );
  assert.equal(ui.planWelcomeProfile({ ...connected, sharing: false }, acknowledged), undefined);
});

test("only an explicit ChatGPT plan limit gets the manage-usage action", () => {
  const error = "ChatGPT plan sharing has reached a usage limit. Review ChatGPT Settings → Usage.";
  assert.equal(ui.isChatGPTUsageLimit("chatgpt", error), true);
  assert.equal(ui.isChatGPTUsageLimit("codex", error), false);
  assert.equal(ui.isChatGPTUsageLimit("chatgpt", `Unrelated message: ${error}`), false);
  assert.equal(ui.isChatGPTUsageLimit("chatgpt", "ChatGPT is receiving too many requests."), false);
  assert.equal(ui.isChatGPTUsageLimit("chatgpt", "ChatGPT could not check plan usage."), false);
});
