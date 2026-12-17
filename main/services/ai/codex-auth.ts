import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const STORES = new Set(["file", "keyring", "auto", "ephemeral"]);

/** The top-level `cli_auth_credentials_store` of a Codex config.toml, or null when unset. */
export function authStoreFromConfig(toml: string): string | null {
  for (const raw of toml.split("\n")) {
    const line = raw.trim();
    // Top-level keys come before the first table header.
    if (line.startsWith("[")) return null;
    const match = /^(["']?)cli_auth_credentials_store\1\s*=\s*(["'])([a-z]+)\2\s*(?:#.*)?$/.exec(
      line,
    );
    if (match) return STORES.has(match[3]!) ? match[3]! : null;
  }
  return null;
}

/**
 * `--ignore-user-config` also drops where the user's Codex login is stored, so a login kept in
 * the Keychain would send no credentials. Pass just that one setting through.
 */
export async function codexAuthArgs(env: NodeJS.ProcessEnv): Promise<string[]> {
  const home = env.CODEX_HOME || path.join(os.homedir(), ".codex");
  const toml = await fs
    .readFile(path.join(home, "config.toml"), "utf8")
    .catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw new Error(
        "DayBoard couldn't verify the ChatGPT credential store. Check your Codex configuration.",
      );
    });
  const store = authStoreFromConfig(toml);
  if (!store && /^[ \t]*["']?cli_auth_credentials_store["']?\s*=/m.test(toml))
    throw new Error(
      "DayBoard couldn't verify the ChatGPT credential store. Check your Codex configuration.",
    );
  // Pin the CLI default as well, so a separate config layer can't select a different
  // store for login status than for exec with --ignore-user-config.
  return ["-c", `cli_auth_credentials_store=${JSON.stringify(store ?? "file")}`];
}
