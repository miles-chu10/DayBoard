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
