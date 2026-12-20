import assert from "node:assert/strict";
import { test } from "node:test";
import { searchSettings } from "./settings-search";
import type { SettingsTab } from "@shared/settings-navigation";

const tabs: SettingsTab[] = ["general", "sources", "ai", "mcp", "license", "updates"];

test("finds exact and plain-language matches across settings sections", () => {
  assert.equal(searchSettings("  REPLY LANGUAGE ", tabs)[0]?.target, "language");
  assert.equal(searchSettings("dark theme", tabs)[0]?.target, "appearance");
  assert.equal(searchSettings("sync reminders", tabs)[0]?.target, "list-sync");
  assert.equal(searchSettings("download automatically", tabs)[0]?.target, "updates");
  assert.equal(searchSettings("MCP Servers", tabs)[0]?.target, "mcp");
  assert.equal(searchSettings("ChatGPT via Codex", tabs)[0]?.target, "codex-setup");
  assert.equal(searchSettings("ChatGPT via Codex", tabs)[0]?.fallback, "provider");
  assert.equal(searchSettings("Mac calendar", tabs)[0]?.target, "mac-calendars");
  assert.equal(searchSettings("iCloud", tabs)[0]?.target, "mac-calendars");
  assert.equal(searchSettings("Google Calendars", tabs)[0]?.target, "calendars");
  assert.equal(searchSettings("mail notifications", tabs)[0]?.target, "mail");
});

test("lands on the control a query names, not a neighbour", () => {
  // API providers and the default provider open the picker, not ChatGPT via Codex setup.
  assert.equal(searchSettings("OpenAI API", tabs)[0]?.target, "provider");
  assert.equal(searchSettings("default provider", tabs)[0]?.target, "provider");
  assert.equal(searchSettings("Gemini", tabs)[0]?.target, "provider");
  // Quick Capture's switch and shortcut live in General; AI features have their own switches.
  assert.equal(searchSettings("Quick Capture", tabs)[0]?.target, "menu-bar");
  assert.equal(searchSettings("menu bar icon", tabs)[0]?.target, "menu-bar");
  for (const feature of ["meeting prep", "Reply drafts", "Natural-language capture"]) {
    const results = searchSettings(feature, tabs);
    assert.equal(results[0]?.target, "ai-feature-list", feature);
  }
  // With the feature list hidden (AI off), the master switch is still offered.
  assert.ok(searchSettings("meeting prep", tabs).some(({ target }) => target === "ai-features"));
  for (const feature of ["Reply drafts", "Daily briefing", "Natural-language capture"]) {
    const results = searchSettings(feature, tabs);
    assert.ok(
      results.some(({ target }) => target === "ai-features"),
      feature,
    );
  }
  assert.equal(searchSettings("enable AI", tabs)[0]?.target, "ai-features");
  // A provider plus one of its options opens the picker; the provider alone opens its setup.
  assert.equal(searchSettings("ChatGPT reasoning effort", tabs)[0]?.target, "provider");
  assert.equal(searchSettings("Claude sign in", tabs)[0]?.target, "provider");
  assert.equal(searchSettings("ChatGPT", tabs)[0]?.target, "codex-setup");
  assert.equal(searchSettings("Codex", tabs)[0]?.target, "codex-setup");
  // Exact control labels.
  assert.equal(searchSettings("Undo send", tabs)[0]?.target, "mail");
  assert.equal(searchSettings("Remind me if no reply", tabs)[0]?.target, "mail");
  assert.equal(
    searchSettings("Download and install updates automatically", tabs)[0]?.target,
    "updates",
  );
});

test("skips unavailable sections and empty or unmatched input", () => {
  assert.equal(searchSettings("license", tabs)[0]?.tab, "license");
  assert.deepEqual(
    searchSettings(
      "license",
      tabs.filter((tab) => tab !== "license"),
    ),
    [],
  );
  for (const query of ["", "  ", "???", "zxq-no-match"]) {
    assert.deepEqual(searchSettings(query, tabs), []);
  }
});
