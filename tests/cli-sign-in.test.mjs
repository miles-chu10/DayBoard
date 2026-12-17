import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import process from "node:process";
import test, { after } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const temporary = await fs.mkdtemp(path.join(os.tmpdir(), "dayboard-cli-sign-in-"));
after(() => fs.rm(temporary, { recursive: true, force: true }));

// The fake CLI each test points `resolveCli` at.
globalThis.__cliSignInFixture = { bin: null };
const stubs = {
  name: "cli-sign-in-stubs",
  setup(build) {
    build.onResolve({ filter: /^\.\/cli-binaries\.js$/ }, () => ({
      path: "cli-binaries",
      namespace: "cli-sign-in-stub",
    }));
    build.onResolve({ filter: /^\.\.\/shell-env\.js$/ }, () => ({
      path: "shell-env",
      namespace: "cli-sign-in-stub",
    }));
    build.onLoad({ filter: /.*/, namespace: "cli-sign-in-stub" }, (args) => ({
      loader: "js",
      contents:
        args.path === "cli-binaries"
          ? `export const CLI_ENV_STRIP = { claude: [], codex: [], gemini: [], grok: [] };
             export const resolveCli = async () => globalThis.__cliSignInFixture.bin;`
          : `export const getCliEnv = async () => ({ ...process.env });`,
    }));
  },
};

const {
  antigravitySignInScript,
  cancelCliSignIn,
  cliLoginState,
  parseClaudeAuthStatus,
  parseCodexLoginStatus,
  signInUrl,
  startCliSignIn,
} = await loadTs("main/services/ai/cli-sign-in.ts", [stubs]);
const { getCliEnv } = await loadTs("main/services/shell-env.ts");

async function fakeCli(name, body) {
  const file = path.join(temporary, name);
  await fs.writeFile(file, `#!/bin/sh\n${body}\n`, { mode: 0o755 });
  return file;
}

function hooks() {
  const finished = [];
  let resolveFinished;
  const done = new Promise((resolve) => (resolveFinished = resolve));
  return {
    finished,
    done,
    openTerminalScript: async () => {
      throw new Error("Terminal must not open");
    },
    onFinished: (provider, ok) => {
      finished.push({ provider, ok });
      resolveFinished();
    },
  };
}

test("reads Claude Code's sign-in status without exposing other login kinds", () => {
  assert.deepEqual(
    parseClaudeAuthStatus(
      JSON.stringify({ loggedIn: true, authMethod: "claude.ai", email: "a@example.com" }),
    ),
    { signedIn: true, account: "a@example.com" },
  );
  assert.deepEqual(
    parseClaudeAuthStatus(JSON.stringify({ loggedIn: true, authMethod: "api_key" })),
    { signedIn: true, account: undefined },
  );
  assert.deepEqual(parseClaudeAuthStatus(JSON.stringify({ loggedIn: false })), {
    signedIn: false,
  });
  assert.equal(parseClaudeAuthStatus("not json"), null);
  assert.equal(parseClaudeAuthStatus(JSON.stringify({ email: "x" })), null);
});

test("reads Codex's ChatGPT sign-in and separates API-key logins", () => {
  assert.deepEqual(parseCodexLoginStatus(0, "Logged in using ChatGPT\n"), { signedIn: true });
  assert.deepEqual(parseCodexLoginStatus(1, "Not logged in\n"), { signedIn: false });
  assert.deepEqual(parseCodexLoginStatus(0, "Logged in using an API key - sk-…\n"), {
    signedIn: null,
    otherLogin: true,
  });
  assert.deepEqual(parseCodexLoginStatus(1, "env: node: No such file or directory"), {
    signedIn: null,
  });
});

test("reads Codex's login status from stderr, where Codex prints it", async () => {
  const bin = await fakeCli("codex-status", 'echo "Logged in using ChatGPT" >&2');
  assert.deepEqual(await cliLoginState("codex", bin), { signedIn: true });
  const out = await fakeCli("codex-signed-out", 'echo "Not logged in" >&2\nexit 1');
  assert.deepEqual(await cliLoginState("codex", out), { signedIn: false });
});

test("finds the sign-in link in colored CLI output", () => {
  const esc = String.fromCharCode(0x1b);
  assert.equal(
    signInUrl(
      `${esc}[1mOpen this link:${esc}[0m https://auth.openai.com/oauth/authorize?x=1&y=2\n`,
    ),
    "https://auth.openai.com/oauth/authorize?x=1&y=2",
  );
  assert.equal(signInUrl("Waiting for http://localhost:1455/auth/callback"), null);
  assert.equal(signInUrl("nothing here"), null);
});

test("quotes the Antigravity path in its Terminal script", () => {
  const script = antigravitySignInScript("/Users/me/It's here/agy");
  assert.match(script, /^#!\/bin\/zsh -l\n/);
  assert.match(script, /exec '\/Users\/me\/It'\\''s here\/agy'\n$/);
});

test("the CLI's own folder comes first on PATH, so its Node script finds node", async () => {
  const env = await getCliEnv("/opt/fake-node/bin/codex", ["OPENAI_API_KEY"]);
  assert.equal(env.PATH.split(":")[0], "/opt/fake-node/bin");
  assert.equal(env.PATH.split(":").filter((part) => part === "/opt/fake-node/bin").length, 1);
  assert.equal("OPENAI_API_KEY" in env, false);
});

test("returns the sign-in link and keeps the CLI waiting for the browser", async () => {
  globalThis.__cliSignInFixture.bin = await fakeCli(
    "codex-waits",
    'if [ "$2" = status ]; then echo "Not logged in" >&2; exit 1; fi\necho "Help https://example.org/guide"\necho "Open https://auth.openai.com/oauth/authorize?state=abc to sign in"\nread _line\nexit 0',
  );
  const hook = hooks();
  const start = await startCliSignIn("codex", hook);
  assert.deepEqual(start, {
    kind: "browser",
    url: "https://auth.openai.com/oauth/authorize?state=abc",
  });
  assert.deepEqual(hook.finished, [], "still waiting on the browser");
  cancelCliSignIn("codex");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.deepEqual(hook.finished, [], "a cancelled sign-in reports nothing");
});

test("reports a finished sign-in", async () => {
  globalThis.__cliSignInFixture.bin = await fakeCli(
    "grok-finishes",
    'echo "Visit https://accounts.example.com/device"\nsleep 0.2\nexit 0',
  );
  const hook = hooks();
  assert.equal((await startCliSignIn("grok", hook)).kind, "browser");
  await hook.done;
  assert.deepEqual(hook.finished, [{ provider: "grok", ok: true }]);
});

test("a CLI that is already signed in finishes without a link", async () => {
  globalThis.__cliSignInFixture.bin = await fakeCli("claude-done", 'echo "Already logged in"');
  const hook = hooks();
  assert.deepEqual(await startCliSignIn("claude", hook), { kind: "signed-in" });
  assert.deepEqual(hook.finished, [{ provider: "claude", ok: true }]);
});

test("a failed sign-in rejects and says so", async () => {
  globalThis.__cliSignInFixture.bin = await fakeCli(
    "codex-fails",
    'if [ "$2" = status ]; then echo "Not logged in" >&2; exit 1; fi\necho "boom" >&2\nexit 3',
  );
  const hook = hooks();
  await assert.rejects(startCliSignIn("codex", hook), /Sign-in didn't finish/);
  assert.deepEqual(hook.finished, [{ provider: "codex", ok: false }]);
});

test("asks for the CLI to be installed first", async () => {
  globalThis.__cliSignInFixture.bin = null;
  await assert.rejects(startCliSignIn("codex", hooks()), /Install the command-line tool first/);
});

test("Antigravity signs in from a Terminal window it opens", async () => {
  globalThis.__cliSignInFixture.bin = "/usr/local/bin/agy";
  let opened = null;
  const start = await startCliSignIn("gemini", {
    openTerminalScript: async (file) => {
      opened = file;
    },
    onFinished: () => assert.fail("no process to finish"),
  });
  assert.deepEqual(start, { kind: "terminal" });
  assert.match(opened, /Antigravity sign-in\.command$/);
  const stat = await fs.stat(opened);
  assert.equal(stat.mode & 0o777, 0o700);
  assert.match(await fs.readFile(opened, "utf8"), /exec '\/usr\/local\/bin\/agy'/);
  await fs.rm(path.dirname(opened), { recursive: true, force: true });
});

process.on("exit", () => delete globalThis.__cliSignInFixture);

test("only a positive and unambiguous Codex result confirms the ChatGPT plan", () => {
  for (const text of [
    "Not logged in using ChatGPT",
    "Logged in using ChatGPT access token",
    "Logged in using ChatGPT\nAPI key configured - fixture",
    "Old login: Logged in using ChatGPT",
  ])
    assert.equal(parseCodexLoginStatus(0, text).signedIn, null);
  assert.equal(parseCodexLoginStatus(null, "Not logged in").signedIn, null);
  assert.equal(parseCodexLoginStatus(0, "\x1b[32mLogged in using ChatGPT\x1b[0m\n").signedIn, true);
});

test("a successful Codex process must confirm the subscription after browser login", async () => {
  for (const [text, ok] of [
    ["Logged in using ChatGPT", true],
    ["API key configured - fixture", false],
    ["unknown", false],
  ]) {
    globalThis.__cliSignInFixture.bin = await fakeCli(
      "codex-browser-" + text.split(" ")[0],
      `if [ "$2" = status ]; then
  if [ -e "$0.finished" ]; then echo "${text}" >&2; exit 0; fi
  echo "Not logged in" >&2; exit 1
fi
echo "https://auth.openai.com/oauth/authorize?fixture=1"
touch "$0.finished"`,
    );
    const hook = hooks();
    assert.equal((await startCliSignIn("codex", hook)).kind, "browser");
    await hook.done;
    assert.deepEqual(hook.finished, [{ provider: "codex", ok }]);
  }
});

test("Codex sign-in never replaces an existing API-key login", async () => {
  globalThis.__cliSignInFixture.bin = await fakeCli(
    "codex-existing-key",
    'if [ "$2" = status ]; then echo "API key configured - fixture-private" >&2; exit 0; fi\necho "unexpected login" >&2',
  );
  const hook = hooks();
  await assert.rejects(startCliSignIn("codex", hook), /ChatGPT/);
  assert.deepEqual(hook.finished, []);
});

test("two windows share one pending Codex browser sign-in", async () => {
  const bin = await fakeCli(
    "codex-once",
    'if [ "$2" = status ]; then echo "Not logged in" >&2; exit 1; fi\necho login >> "$0.log"\necho "https://auth.openai.com/oauth/authorize?fixture=1"\nsleep 0.3\nexit 1',
  );
  globalThis.__cliSignInFixture.bin = bin;
  const hook = hooks();
  try {
    const [first, second] = await Promise.all([
      startCliSignIn("codex", hook),
      startCliSignIn("codex", hook),
    ]);
    assert.deepEqual(first, second);
    assert.equal(await fs.readFile(bin + ".log", "utf8"), "login\n");
  } finally {
    cancelCliSignIn("codex");
  }
});
