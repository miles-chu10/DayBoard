import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const read = async (path) =>
  (await readFile(new URL(`../${path}`, import.meta.url), "utf8")).replace(/\s+/g, " ");

// The Assistant's snapshot limits live in the app; the site states them. This keeps the two in step.
test("the site's list of what the Assistant sends matches the app", async () => {
  const snapshot = (await read("renderer/lib/ai-prompts.ts"))
    .split("export function buildAssistantSnapshot")[1]
    .split("export const PREP_SYSTEM")[0];
  for (const [what, code] of [
    ["60 events", "events.slice(0, 60)"],
    ["80 open tasks", ".slice(0, 80)"],
    ["30 latest emails", ".slice(0, 30)"],
    ["1,500 characters of notes", "oneLine(notes).slice(0, 1_500)"],
    ["name and email", "User: ${input.userName"],
  ])
    assert.ok(snapshot.includes(code), what);

  for (const page of ["privacy", "docs", "support", "index"]) {
    const html = await read(`website/${page}.html`);
    for (const wording of [
      /up to 60 events, 80 open tasks and reminders, and your 30 latest emails/,
      /your name, .{0,60}your Google email address/,
      /meeting notes you imported|import meeting notes from Granola/,
    ])
      assert.match(html, wording, page);
  }
  for (const page of ["privacy", "docs"])
    assert.match(await read(`website/${page}.html`), /up to 1,500 characters of/, page);
});

test("the privacy page names the setting that stops meeting notes", async () => {
  assert.match(
    await read("renderer/settings/system-panels-settings.tsx"),
    /label="Meeting notes from Granola"/,
  );
  assert.match(
    await read("website/privacy.html"),
    /turn off <strong>Settings → General → Meeting notes from Granola<\/strong>/,
  );
});

test("the privacy page's Google section says the email address goes to any provider", async () => {
  const prompts = await read("renderer/lib/ai-prompts.ts");
  assert.match(prompts, /\$\{input\.userEmail \? ` \(\$\{input\.userEmail\}\)`/);
  const shared = (await read("website/privacy.html"))
    .split("<strong>Who it's shared with:</strong>")[1]
    .split("</li>")[0];
  assert.match(shared, /calendars, events and tasks go only to an OpenAI, Anthropic/);
  assert.match(shared, /Your Google email address goes to whichever provider you chose/);
});

test("the site says edited reply drafts go to the provider while memory is on", async () => {
  const memory = await read("main/services/agent-memory.ts");
  assert.ok(memory.includes("draft.slice(0, 4_000)") && memory.includes("sent.slice(0, 4_000)"));
  assert.match(
    await read("website/privacy.html"),
    /sending a reply you edited .{0,120}4,000 characters/,
  );
  assert.match(
    await read("website/docs.html"),
    /sending a reply you edited .{0,60}sends both versions/,
  );
});

test("the privacy page names the switch for custom MCP tools in the Assistant", async () => {
  assert.match(await read("renderer/settings/mcp-tab.tsx"), /label="Use MCP tools in Assistant"/);
  assert.match(await read("website/privacy.html"), /<strong>Use MCP tools in Assistant<\/strong>/);
});
