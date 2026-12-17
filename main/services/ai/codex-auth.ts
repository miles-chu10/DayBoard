import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

const STORES = new Set(["file", "keyring", "auto", "ephemeral"]);
const KEY = /^(["']?)cli_auth_credentials_store\1\s*=/;
const ASSIGNMENT = /^(["']?)cli_auth_credentials_store\1\s*=\s*(["'])([a-z]+)\2\s*(?:#.*)?$/;
const CONFIG_ERROR =
  "DayBoard couldn't verify the ChatGPT credential store. Check your Codex configuration.";

/**
 * The first line of every statement, and whether it comes before the first table header. Lines
 * inside a multiline string, array or inline table belong to the value they continue, so a line
 * of instructions that starts with `[` is not a table header. Null when a multiline string never
 * closes.
 */
function statements(toml: string): { line: string; topLevel: boolean }[] | null {
  const found: { line: string; topLevel: boolean }[] = [];
  let topLevel = true;
  let depth = 0;
  let lineStart = true;
  for (let i = 0; i < toml.length;) {
    const char = toml[i]!;
    if (lineStart && depth === 0) {
      const end = toml.indexOf("\n", i);
      const line = toml.slice(i, end < 0 ? toml.length : end).trim();
      if (line.startsWith("[")) topLevel = false;
      else if (line) found.push({ line, topLevel });
    }
    lineStart = char === "\n";
    if (char === "#") {
      const end = toml.indexOf("\n", i);
      i = end < 0 ? toml.length : end;
    } else if (char === '"' || char === "'") {
      // Only basic (double-quoted) strings have backslash escapes.
      const escapes = char === '"';
      const fence = char.repeat(3);
      if (toml.startsWith(fence, i)) {
        i += 3;
        while (i < toml.length && !toml.startsWith(fence, i))
          i += escapes && toml[i] === "\\" ? 2 : 1;
        if (i >= toml.length) return null;
        i += 3;
        // A multiline string may end with up to two of its own quotes before the fence.
        for (let extra = 0; extra < 2 && toml[i] === char; extra++) i++;
      } else {
        i++;
        while (i < toml.length && toml[i] !== char && toml[i] !== "\n")
          i += escapes && toml[i] === "\\" ? 2 : 1;
        if (toml[i] === char) i++;
      }
    } else {
      if (char === "[" || char === "{") depth++;
      else if (char === "]" || char === "}") depth = Math.max(0, depth - 1);
      i++;
    }
  }
  return found;
}

/**
 * The store to pass to Codex: undefined when the config doesn't set one, null when it sets one
 * DayBoard can't read with certainty (an unknown value, a table-scoped key or a broken file).
 */
function configuredAuthStore(toml: string): string | null | undefined {
  const lines = statements(toml);
  if (!lines) return null;
  const assignments = lines.filter(({ line }) => KEY.test(line));
  const top = assignments.find((assignment) => assignment.topLevel);
  if (!top) return assignments.length ? null : undefined;
  const store = ASSIGNMENT.exec(top.line)?.[3];
  return store && STORES.has(store) ? store : null;
}

/** The top-level `cli_auth_credentials_store` of a Codex config.toml, or null when unset. */
export function authStoreFromConfig(toml: string): string | null {
  return configuredAuthStore(toml) ?? null;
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
      throw new Error(CONFIG_ERROR);
    });
  const store = configuredAuthStore(toml);
  if (store === null) throw new Error(CONFIG_ERROR);
  // Pin the CLI default as well, so a separate config layer can't select a different
  // store for login status than for exec with --ignore-user-config.
  return ["-c", `cli_auth_credentials_store=${JSON.stringify(store ?? "file")}`];
}
