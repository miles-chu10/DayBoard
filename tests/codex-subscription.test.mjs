import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

// Run the real subscription adapter against a private executable. Neither the user's
// CLI nor the login shell, credentials, network or settings participate.
async function fixture(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "dayboard-subscription-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const bin = path.join(home, "codex");
  const mode = (value) => fs.writeFile(path.join(home, "mode"), value);
  const calls = async () =>
    (await fs.readFile(path.join(home, "calls"), "utf8")).trim().split("\n");
  await fs.writeFile(
    bin,
    `#!/bin/sh
echo "$*" >> "$HOME/calls"
case "$*" in
  --version) echo 'codex-cli fixture' ;;
  *'login status'*)
    if [ -e "$HOME/split" ]; then
      case "$*" in
        *'cli_auth_credentials_store="keyring"'*) echo 'Logged in using ChatGPT' >&2 ;;
        *'cli_auth_credentials_store='*) echo 'API key configured - fixture-private' >&2 ;;
        *) echo 'Logged in using ChatGPT' >&2 ;;
      esac
      exit 0
    fi
    case "$(cat "$HOME/mode")" in
      plan) echo 'Logged in using ChatGPT' >&2 ;;
      key) echo 'API key configured - fixture-private' >&2 ;;
      out) echo 'Not logged in' >&2; exit 1 ;;
      *) echo 'Unrecognized login fixture-private' >&2 ;;
    esac ;;
  *'debug models'*)
    echo '{"models":[{"slug":"fixture","visibility":"list"}]}'
    if [ -e "$HOME/change" ]; then echo key > "$HOME/mode"; fi ;;
  exec*)
    cat > /dev/null
    echo '{"type":"agent_message","message":"OK"}' ;;
  *) exit 10 ;;
esac
`,
    { mode: 0o755 },
  );
  const files = {
    "index.js": `export const app = { getPath: () => ${JSON.stringify(home)} }; export const logger = {};`,
    "cli-binaries.js": `export const CLI_ENV_STRIP = {codex: []}; export const resolveCli = async () => ${JSON.stringify(bin)};`,
    "shell-env.js": `export const getCliEnv = async () => ({PATH: "/bin:/usr/bin", HOME: ${JSON.stringify(home)}, CODEX_HOME: ${JSON.stringify(home)}}); export const toStringEnv = x => x;`,
    "settings-store.js": `export const getSettings = async () => ({ai: globalThis[${JSON.stringify(home)}] ?? {}});`,
    "api-providers.js": "export const API_LABEL = {};",
    "api-keys.js": "export const isApiProvider = () => false;",
    "node-pty": "export const spawn = () => { throw Error('unexpected PTY'); };",
  };
  const stubs = {
    name: "local-cli",
    setup(build) {
      build.onResolve({ filter: /.*/ }, ({ path: source }) => {
        const file = path.basename(source);
        if (Object.hasOwn(files, file)) return { path: file, namespace: "fixture" };
      });
      build.onLoad({ filter: /.*/, namespace: "fixture" }, ({ path: file }) => ({
        contents: files[file],
        loader: "js",
      }));
    },
  };
  const cli = await loadTs("main/services/ai/cli-providers.ts", [stubs]);
  const models = await loadTs("main/services/ai/codex-models.ts", [stubs]);
  const run = (codexModel) =>
    cli.runCliCompletion({
      provider: "codex",
      codexModel,
      prompt: "synthetic",
      system: "synthetic",
      mcpServers: [],
      signal: new AbortController().signal,
      timeoutMs: 2000,
      onDelta: () => {},
      onTool: () => {},
    });
  return {
    home,
    mode,
    calls,
    run,
    available: cli.codexAvailable,
    check: (verify) => cli.checkCliProvider("codex", verify),
    beforeTrial: cli.assertCodexLoginBeforeTrial,
    settings: (ai) => {
      globalThis[home] = ai;
      t.after(() => delete globalThis[home]);
    },
    list: models.listCodexModels,
  };
}

for (const [login, reason] of [
  ["key", "other-login"],
  ["out", "not-logged-in"],
  ["unknown", "failed"],
]) {
  test(`Codex ${login} status cannot send prompts or discover models`, async (t) => {
    const f = await fixture(t);
    await f.mode(login);
    assert.equal(await f.available(), false);
    for (const verify of [false, true]) {
      const state = await f.check(verify);
      assert.equal(state.ok, false);
      assert.equal(state.reason, reason);
      assert.doesNotMatch(JSON.stringify(state), /fixture-private/);
    }
    await assert.rejects(f.run(), /ChatGPT/);
    await assert.rejects(f.list(true), /ChatGPT/);
    assert.equal(
      (await f.calls()).some((line) => /exec|debug models/.test(line)),
      false,
    );
  });
}

test("Codex verification stays local and a changed login blocks the next prompt", async (t) => {
  const f = await fixture(t);
  await f.mode("plan");
  assert.equal(await f.available(), true);
  const state = await f.check(true);
  assert.equal(state.ok && state.signedIn, true);
  assert.equal(
    (await f.calls()).some((line) => /exec|debug models/.test(line)),
    false,
  );
  assert.equal(await f.run(), "OK");
  assert.equal((await f.list(true))[0].slug, "fixture");
  await f.mode("key");
  await assert.rejects(f.list(false), /ChatGPT/);
  await assert.rejects(f.run(), /ChatGPT/);
  await assert.rejects(f.list(true), /ChatGPT/);
  assert.equal((await f.calls()).filter((line) => line.startsWith("exec")).length, 1);
  assert.equal((await f.calls()).filter((line) => line.includes("debug models")).length, 1);
});

test("Codex checks the login after resolving the requested model", async (t) => {
  const f = await fixture(t);
  await f.mode("plan");
  await fs.writeFile(path.join(f.home, "change"), "");
  await assert.rejects(f.run("fixture"), /ChatGPT/);
  assert.equal(
    (await f.calls()).some((line) => line.startsWith("exec")),
    false,
  );
});

test("Codex checks the same credential store that exec will read", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.home, "split"), "");
  const config = path.join(f.home, "config.toml");
  await fs.writeFile(config, "cli_auth_credentials_store = 'keyring'\n");
  assert.equal(await f.run(), "OK");
  const calls = await f.calls();
  assert.match(calls.at(-2), /cli_auth_credentials_store="keyring".*login status/);
  assert.match(calls.at(-1), /^exec .*cli_auth_credentials_store="keyring"/);
  // An unrecognized setting must never let a user's configured store vouch for the file default.
  await fs.writeFile(config, "cli_auth_credentials_store = 'unknown'\n");
  await assert.rejects(f.run(), /ChatGPT/);
  assert.equal((await f.calls()).filter((call) => call.startsWith("exec")).length, 1);
});

test("Codex reads the credential store past multiline instructions", async (t) => {
  const f = await fixture(t);
  await fs.writeFile(path.join(f.home, "split"), "");
  await fs.writeFile(
    path.join(f.home, "config.toml"),
    'instructions = """\nReply briefly.\n[notes]\ncli_auth_credentials_store = "file"\n"""\n' +
      'cli_auth_credentials_store = "keyring"\n',
  );
  assert.equal(await f.run(), "OK");
  assert.match((await f.calls()).at(-1), /^exec .*cli_auth_credentials_store="keyring"/);
});

test("a Codex login DayBoard refuses doesn't start an unused trial or run inference", async (t) => {
  const f = await fixture(t);
  const { createLicenseOperations } = await loadTs("main/services/license/license-operations.ts");
  let started = false;
  const operations = createLicenseOperations({
    mode: () => "configured",
    checkoutUrl: "",
    beforeTrialStart: f.beforeTrial,
    getService: async () => ({
      hasStarted: async () => started,
      startTrial: async () => void (started = true),
      refresh: async () => ({ state: "trial", daysLeft: 14 }),
    }),
  });
  f.settings({ provider: "codex", assistantProvider: "" });
  for (const login of ["key", "out", "unknown"]) {
    await f.mode(login);
    for (const channel of ["ai:run", "ai:assistant", "memory:learn", undefined]) {
      await assert.rejects(operations.assertLicenseAccess(channel), /ChatGPT/);
    }
  }
  assert.equal(started, false);
  assert.equal(
    (await f.calls()).some((line) => /exec|debug models/.test(line)),
    false,
  );
  // Dictation and an Assistant on another provider never reach Codex, so they aren't held back.
  f.settings({ provider: "codex", assistantProvider: "openai" });
  await operations.assertLicenseAccess("ai:assistant");
  assert.equal(started, true);
  started = false;
  await operations.assertLicenseAccess("assistant:transcribe");
  assert.equal(started, true);
  // A valid ChatGPT login starts the trial, and a started trial isn't rechecked.
  started = false;
  f.settings({ provider: "openai", assistantProvider: "codex" });
  await assert.rejects(operations.assertLicenseAccess("ai:assistant"), /ChatGPT/);
  await f.mode("plan");
  await operations.assertLicenseAccess("ai:assistant");
  assert.equal(started, true);
  await f.mode("key");
  await operations.assertLicenseAccess("ai:assistant");
});
