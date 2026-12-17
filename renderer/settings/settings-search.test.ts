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
  assert.equal(searchSettings("ChatGPT via Codex", tabs)[0]?.target, "provider");
  assert.equal(searchSettings("Mac calendar", tabs)[0]?.target, "mac-calendars");
  assert.equal(searchSettings("iCloud", tabs)[0]?.target, "mac-calendars");
  assert.equal(searchSettings("Google Calendars", tabs)[0]?.target, "calendars");
  assert.equal(searchSettings("mail notifications", tabs)[0]?.target, "mail");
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
