import { execFile, spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import type { CliProviderId, CliSignInStart, ProviderStatus } from "../../shared-types.js";
import { getCliEnv } from "../shell-env.js";
import { CLI_ENV_STRIP, resolveCli } from "./cli-binaries.js";

export interface CliLoginState {
  /** null when the CLI can't report it without sending a request. */
  signedIn: boolean | null;
  account?: string;
  otherLogin?: boolean;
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
 * non-zero when signed out. Never forward its raw output, which can include a masked key.
 */
export function parseCodexLoginStatus(code: number | null, output: string): CliLoginState {
  const status = output.replace(ANSI, "").trim();
  if (code === 0 && /^logged in using chatgpt$/i.test(status)) return { signedIn: true };
  if (code === 1 && /^not logged in$/i.test(status)) return { signedIn: false };
  if (
    code === 0 &&
    /^(?:api key configured|logged in using (?:an? api key|access token|personal access token|amazon bedrock|workload identity))\b/i.test(
      status,
    )
  )
    return { signedIn: null, otherLogin: true };
  return { signedIn: null };
}

export function codexLoginIssue(
  login: CliLoginState,
): Extract<ProviderStatus, { ok: false }> | null {
  if (login.signedIn === true) return null;
  if (login.signedIn === false)
    return {
      ok: false,
      reason: "not-logged-in",
      message:
        "Codex isn't signed in. Choose Sign in with ChatGPT in Settings › AI, then try again.",
    };
  if (login.otherLogin)
    return {
      ok: false,
      reason: "other-login",
      message:
        "Codex is using a different login. Switch to ChatGPT in Codex and check again, or choose OpenAI API in Settings › AI to use an API key.",
    };
  return {
    ok: false,
    reason: "failed",
    message:
      "DayBoard couldn't verify a ChatGPT login. Run codex login status in Terminal and check again.",
  };
}

/** Reads each CLI's own sign-in record without sending a model request. */
export async function cliLoginState(
  provider: CliProviderId,
  bin: string,
  environment?: NodeJS.ProcessEnv,
  codexOverrides: string[] = [],
): Promise<CliLoginState> {
  const env = environment ?? (await getCliEnv(bin, CLI_ENV_STRIP[provider]));
  if (provider === "claude") {
    const { stdout } = await runQuiet(bin, ["auth", "status"], env);
    return parseClaudeAuthStatus(stdout) ?? { signedIn: null };
  }
  if (provider === "codex") {
    // Codex prints its login status on stderr.
    const { code, stdout, stderr } = await runQuiet(
      bin,
      [...codexOverrides, "login", "status"],
      env,
    );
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
export function signInUrl(output: string, provider?: CliProviderId): string | null {
  const links = output.replace(ANSI, "").match(/https:\/\/[^\s"'<>]+/g) ?? [];
  return (
    links.find(
      (link) =>
        provider !== "codex" || /^https:\/\/auth\.openai\.com\/oauth\/authorize\?/.test(link),
    ) ?? null
  );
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

type SignInHooks = {
  openTerminalScript: (file: string) => Promise<void>;
  onFinished: (provider: CliProviderId, ok: boolean) => void;
};
const active = new Map<
  CliProviderId,
  { controller: AbortController; result: Promise<CliSignInStart> }
>();

export function cancelCliSignIn(provider: CliProviderId): void {
  active.get(provider)?.controller.abort();
  active.delete(provider);
}

/**
 * Starts the provider CLI's own browser sign-in and keeps it running until the browser comes back
 * to the CLI's local callback. Resolves once the CLI prints its sign-in link.
 */
export function startCliSignIn(
  provider: CliProviderId,
  hooks: SignInHooks,
): Promise<CliSignInStart> {
  // Two windows can ask before the first login status check returns.
  const pending = active.get(provider);
  if (pending) return pending.result;
  const controller = new AbortController();
  const finish = () => {
    if (active.get(provider)?.controller === controller) active.delete(provider);
  };
  const result = launchSignIn(provider, hooks, controller.signal, finish);
  active.set(provider, { controller, result });
  void result.then((start) => {
    if (start.kind !== "browser") finish();
  }, finish);
  return result;
}

async function launchSignIn(
  provider: CliProviderId,
  hooks: SignInHooks,
  signal: AbortSignal,
  finish: () => void,
): Promise<CliSignInStart> {
  const bin = await resolveCli(provider, true);
  signal.throwIfAborted();
  if (!bin) throw new Error("Install the command-line tool first.");
  const args = LOGIN_ARGS[provider];
  if (!args) {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "dayboard-sign-in-"));
    const file = path.join(dir, "Antigravity sign-in.command");
    await fs.writeFile(file, antigravitySignInScript(bin), { mode: 0o700 });
    signal.throwIfAborted();
    await hooks.openTerminalScript(file);
    return { kind: "terminal" };
  }

  const env = await getCliEnv(bin, CLI_ENV_STRIP[provider]);
  if (provider === "codex") {
    const issue = codexLoginIssue(await cliLoginState(provider, bin, env));
    signal.throwIfAborted();
    if (!issue) {
      hooks.onFinished(provider, true);
      return { kind: "signed-in" };
    }
    if (issue.reason !== "not-logged-in") throw new Error(issue.message);
  }
  signal.throwIfAborted();
  const child = spawn(bin, args, {
    env,
    cwd: os.homedir(),
    // stdin stays open: Claude Code also offers a "paste code" prompt and must keep waiting.
    stdio: ["pipe", "pipe", "pipe"],
  });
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
    signal.addEventListener(
      "abort",
      () => {
        child.kill();
        settle(new Error("Sign-in cancelled."));
      },
      { once: true },
    );
    const onData = (chunk: Buffer) => {
      output = `${output}${chunk.toString("utf8")}`.slice(-16_000);
      const url = signInUrl(output, provider);
      if (url) settle({ kind: "browser", url });
    };
    child.stdout?.on("data", onData);
    child.stderr?.on("data", onData);
    child.on("error", (error) => {
      clearTimeout(timer);
      finish();
      settle(error);
    });
    child.on("exit", async (code) => {
      clearTimeout(timer);
      if (signal.aborted) return;
      const ok =
        code === 0 &&
        (provider !== "codex" ||
          (await cliLoginState(provider, bin, env).then(
            (login) => login.signedIn === true,
            () => false,
          )));
      if (signal.aborted) return;
      finish();
      hooks.onFinished(provider, ok);
      // A CLI that is already signed in can finish before printing a link.
      settle(
        ok
          ? { kind: "signed-in" }
          : new Error("Sign-in didn't finish. Try again, or run the sign-in in Terminal."),
      );
    });
  });
}
