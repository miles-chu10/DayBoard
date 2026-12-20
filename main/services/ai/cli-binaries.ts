import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { isAppStoreBuild } from "../../../shared/app-store-build.js";
import type { CliProviderId } from "../../shared-types.js";
import { runLoginShell } from "../shell-env.js";

type CliProvider = CliProviderId;

/** Command names; Gemini subscriptions run through Google's Antigravity CLI. */
const COMMAND: Record<CliProvider, string> = {
  claude: "claude",
  codex: "codex",
  gemini: "agy",
  grok: "grok",
};

const BINARY_CANDIDATES: Record<CliProvider, string[]> = {
  claude: [
    ".claude/local/claude",
    ".local/bin/claude",
    "/opt/homebrew/bin/claude",
    "/usr/local/bin/claude",
    ".npm-global/bin/claude",
    ".bun/bin/claude",
  ],
  codex: [
    ".local/bin/codex",
    "/opt/homebrew/bin/codex",
    "/usr/local/bin/codex",
    ".npm-global/bin/codex",
    ".bun/bin/codex",
  ],
  gemini: [".local/bin/agy", ".gemini/bin/agy", "/opt/homebrew/bin/agy", "/usr/local/bin/agy"],
  grok: [
    ".grok/bin/grok",
    ".local/bin/grok",
    "/opt/homebrew/bin/grok",
    "/usr/local/bin/grok",
    ".npm-global/bin/grok",
    ".bun/bin/grok",
  ],
};

// Subscription mode: API-key variables would silently override the user's subscription login.
export const CLI_ENV_STRIP: Record<CliProvider, string[]> = {
  claude: [
    "ANTHROPIC_API_KEY",
    "ANTHROPIC_AUTH_TOKEN",
    "ANTHROPIC_BASE_URL",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "GOOGLE_APPLICATION_CREDENTIALS",
  ],
  codex: ["OPENAI_API_KEY", "OPENAI_BASE_URL", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN"],
  gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY", "GOOGLE_APPLICATION_CREDENTIALS"],
  grok: ["XAI_API_KEY", "GROK_MODELS_BASE_URL"],
};

// ── Binary resolution ──────────────────────────────────────────────────────────────

async function isExecutable(filePath: string): Promise<boolean> {
  try {
    await fs.access(filePath, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const resolvedBinaries = new Map<CliProvider, string>();

export async function resolveCli(provider: CliProvider, refresh = false): Promise<string | null> {
  if (isAppStoreBuild) return null;
  if (!refresh && resolvedBinaries.has(provider)) return resolvedBinaries.get(provider)!;
  for (const candidate of BINARY_CANDIDATES[provider]) {
    const full = path.isAbsolute(candidate) ? candidate : path.join(os.homedir(), candidate);
    if (await isExecutable(full)) {
      resolvedBinaries.set(provider, full);
      return full;
    }
  }
  const command = COMMAND[provider];
  const lookup = await runLoginShell(`whence -p ${command} 2>/dev/null || command -v ${command}`);
  const found = lookup
    .split("\n")
    .map((line) => line.trim())
    .find((line) => line.startsWith("/"));
  if (found && (await isExecutable(found))) {
    resolvedBinaries.set(provider, found);
    return found;
  }
  resolvedBinaries.delete(provider);
  return null;
}
