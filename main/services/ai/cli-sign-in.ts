import { execFile, spawn, type ChildProcess } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { CliProviderId, CliSignInStart } from "../../shared-types.js";
import { getCliEnv } from "../shell-env.js";
import { CLI_ENV_STRIP, resolveCli } from "./cli-binaries.js";

export interface CliLoginState {
  /** null when the CLI can't report it without sending a request. */
  signedIn: boolean | null;
  account?: string;
}

/** Each CLI's own browser sign-in. Antigravity has no login command; it signs in on first run. */
const LOGIN_ARGS: Partial<Record<CliProviderId, string[]>> = {
  claude: ["auth", "login", "--claudeai"],
  codex: ["login"],
  grok: ["login", "--oauth"],
};

const SIGN_IN_TIMEOUT_MS = 10 * 60_000;
const URL_WAIT_MS = 15_000;

const ESC = String.fromCharCode(0x1b);
const ANSI = new RegExp(`${ESC}\\[[0-?]*[ -/]*[@-~]`, "g");

function runQuiet(
  bin: string,
  args: string[],
  env: NodeJS.ProcessEnv,
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) =>
    execFile(bin, args, { env, timeout: 15_000, maxBuffer: 256 * 1024 }, (error, stdout, stderr) =>
      resolve({
        code: error ? (typeof error.code === "number" ? error.code : null) : 0,
        stdout: String(stdout ?? ""),
        stderr: String(stderr ?? ""),
      }),
    ),
  );
}

/** `claude auth status` prints JSON with `loggedIn`, `authMethod` and `email`. */
export function parseClaudeAuthStatus(text: string): CliLoginState | null {
  try {
    const status = JSON.parse(text) as Record<string, unknown>;
    if (typeof status.loggedIn !== "boolean") return null;
    if (!status.loggedIn) return { signedIn: false };
    return {
      signedIn: true,
      account:
        status.authMethod === "claude.ai" && typeof status.email === "string"
          ? status.email
          : undefined,
    };
  } catch {
    return null;
  }
}

/**
 * `codex login status` exits 0 with "Logged in using ChatGPT" for a subscription login and
 * non-zero when signed out. Any other login (an API key) isn't the ChatGPT plan, so it's unknown.
 */
export function parseCodexLoginStatus(code: number | null, output: string): CliLoginState {
  if (code === 0 && /logged in using chatgpt/i.test(output)) return { signedIn: true };
  if (code !== 0 && /not logged in/i.test(output)) return { signedIn: false };
  return { signedIn: null };
}

/** Reads each CLI's own sign-in record without sending a model request. */
export async function cliLoginState(provider: CliProviderId, bin: string): Promise<CliLoginState> {
  const env = await getCliEnv(bin, CLI_ENV_STRIP[provider]);
  if (provider === "claude") {
    const { stdout } = await runQuiet(bin, ["auth", "status"], env);
    return parseClaudeAuthStatus(stdout) ?? { signedIn: null };
  }
  if (provider === "codex") {
    // Codex prints its login status on stderr.
    const { code, stdout, stderr } = await runQuiet(bin, ["login", "status"], env);
    return parseCodexLoginStatus(code, `${stdout}\n${stderr}`);
  }
  if (provider === "grok") {
    // Grok keeps its session in auth.json and refreshes it itself; Test confirms it still works.
    const home = env.GROK_HOME || path.join(os.homedir(), ".grok");
    const saved = await fs
      .stat(path.join(home, "auth.json"))
      .then((stat) => stat.isFile() && stat.size > 0)
      .catch(() => false);
    return { signedIn: saved };
  }
  return { signedIn: null };
}

/** The first https link a CLI printed, which is its sign-in page. */
export function signInUrl(output: string): string | null {
  const match = /https:\/\/[^\s"'<>]+/.exec(output.replace(ANSI, ""));
  return match ? match[0] : null;
}

/** A Terminal window that runs Antigravity, which signs in with Google in the browser on first run. */
export function antigravitySignInScript(bin: string): string {
  const quoted = `'${bin.replace(/'/g, `'\\''`)}'`;
  return [
    "#!/bin/zsh -l",
    "clear",
    'echo "Antigravity opens your browser to sign in with your Google account."',
    'echo "When it says you are signed in, close this window and go back to DayBoard."',
    "echo",
    "cd ~",
    `exec ${quoted}`,
    "",
  ].join("\n");
}

const active = new Map<CliProviderId, ChildProcess>();

export function cancelCliSignIn(provider: CliProviderId): void {
  active.get(provider)?.kill();
  active.delete(provider);
}

/**
 * Starts the provider CLI's own browser sign-in and keeps it running until the browser comes back
 * to the CLI's local callback. Resolves once the CLI prints its sign-in link.
 */
export async function startCliSignIn(
  provider: CliProviderId,
  hooks: {
    openTerminalScript: (file: string) => Promise<void>;
    onFinished: (provider: CliProviderId, ok: boolean) => void;
  },
): Promise<CliSignInStart> {
  const bin = await resolveCli(provider, true);
  if (!bin) throw new Error("Install the command-line tool first.");
  const args = LOGIN_ARGS[provider];
  if (!args) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dayboard-sign-in-"));
    const file = path.join(dir, "Antigravity sign-in.command");
    await fs.writeFile(file, antigravitySignInScript(bin), { mode: 0o700 });
    await hooks.openTerminalScript(file);
    return { kind: "terminal" };
  }

  cancelCliSignIn(provider);
  const child = spawn(bin, args, {
    env: await getCliEnv(bin, CLI_ENV_STRIP[provider]),
    cwd: os.homedir(),
    // stdin stays open: Claude Code also offers a "paste code" prompt and must keep waiting.
    stdio: ["pipe", "pipe", "pipe"],
  });
  active.set(provider, child);
  const timer = setTimeout(() => child.kill(), SIGN_IN_TIMEOUT_MS);

  return new Promise<CliSignInStart>((resolve, reject) => {
    let output = "";
    let settled = false;
    const settle = (result: CliSignInStart | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(urlTimer);
      if (result instanceof Error) reject(result);
      else resolve(result);
    };
    const urlTimer = setTimeout(() => settle({ kind: "browser", url: null }), URL_WAIT_MS);
    const onData = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-16_000);
      const url = signInUrl(output);
      if (url) settle({ kind: "browser", url });
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (error) => {
      clearTimeout(timer);
      if (active.get(provider) === child) active.delete(provider);
      settle(error);
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (active.get(provider) !== child) return;
      active.delete(provider);
      hooks.onFinished(provider, code === 0);
      // A CLI that is already signed in can finish before printing a link.
      settle(
        code === 0
          ? { kind: "signed-in" }
          : new Error("Sign-in didn't finish. Try again, or run the sign-in in Terminal."),
      );
    });
  });
}
