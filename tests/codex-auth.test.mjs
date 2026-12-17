import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import test from "node:test";
import { loadTs } from "./helpers/load-ts.mjs";

const { authStoreFromConfig, codexAuthArgs } = await loadTs("main/services/ai/codex-auth.ts");

test("reads the top-level Codex credential store", () => {
  assert.equal(
    authStoreFromConfig('cli_auth_credentials_store = "keyring"\nmodel = "x"\n'),
    "keyring",
  );
  assert.equal(authStoreFromConfig('  cli_auth_credentials_store="file" # saved\n'), "file");
  assert.equal(authStoreFromConfig('model = "x"\ncli_auth_credentials_store = "auto"'), "auto");
  assert.equal(authStoreFromConfig("cli_auth_credentials_store = 'keyring'"), "keyring");
  assert.equal(authStoreFromConfig("'cli_auth_credentials_store' = 'file'"), "file");
  assert.equal(authStoreFromConfig('cli_auth_credentials_store = "ephemeral"'), "ephemeral");
});

test("ignores a missing, unknown or table-scoped credential store", () => {
  assert.equal(authStoreFromConfig(""), null);
  assert.equal(authStoreFromConfig('model = "x"\n'), null);
  assert.equal(authStoreFromConfig('cli_auth_credentials_store = "cloud"\n'), null);
  assert.equal(
    authStoreFromConfig('[profiles.work]\ncli_auth_credentials_store = "keyring"\n'),
    null,
    "only the top level applies",
  );
});

test("passes the user's credential store to a run that ignores the user config", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "codex-home-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  assert.deepEqual(
    await codexAuthArgs({ CODEX_HOME: home }),
    ["-c", 'cli_auth_credentials_store="file"'],
    "pin the same file default for status and exec",
  );
  await fs.writeFile(path.join(home, "config.toml"), 'cli_auth_credentials_store = "keyring"\n');
  assert.deepEqual(await codexAuthArgs({ CODEX_HOME: home }), [
    "-c",
    'cli_auth_credentials_store="keyring"',
  ]);
});

test("reads the store after multiline values that look like table headers", async (t) => {
  const multiline = [
    'developer_instructions = """',
    "Follow the playbook:",
    "[Team conventions](https://example.org/playbook)",
    'cli_auth_credentials_store = "ephemeral"',
    'An escaped fence \\""" stays inside.',
    '"""',
    "notes = '''",
    "[not.a.table]",
    "'''",
    "notify = [",
    '  ["terminal-notifier", "-message"],',
    "]",
    'cli_auth_credentials_store = "keyring" # after the values',
    "[profiles.work]",
    'model = "x"',
    "",
  ].join("\n");
  assert.equal(authStoreFromConfig(multiline), "keyring");

  const home = await fs.mkdtemp(path.join(os.tmpdir(), "codex-home-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  await fs.writeFile(path.join(home, "config.toml"), multiline);
  assert.deepEqual(await codexAuthArgs({ CODEX_HOME: home }), [
    "-c",
    'cli_auth_credentials_store="keyring"',
  ]);

  // The store's name inside instructions is text, not a setting.
  await fs.writeFile(
    path.join(home, "config.toml"),
    'developer_instructions = """\ncli_auth_credentials_store = "keyring"\n"""\n',
  );
  assert.deepEqual(await codexAuthArgs({ CODEX_HOME: home }), [
    "-c",
    'cli_auth_credentials_store="file"',
  ]);
});

test("reads the store after a multiline string that ends in its own quotes", () => {
  for (const config of [
    'notify = ["terminal-notifier", "-message", """Review "DayBoard""""]\ncli_auth_credentials_store = "keyring"\n',
    'notify = ["say", """two """""""]\ncli_auth_credentials_store = "keyring"\n',
    "notify = ['''it's 'quoted'''']\ncli_auth_credentials_store = \"keyring\"\n",
  ]) {
    assert.equal(authStoreFromConfig(config), "keyring", config);
  }
});

test("refuses a credential store it can't read with certainty", async (t) => {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), "codex-home-"));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  for (const config of [
    'cli_auth_credentials_store = "cloud"\n',
    "cli_auth_credentials_store = 1\n",
    '[profiles.work]\ncli_auth_credentials_store = "keyring"\n',
    'developer_instructions = """\nnever closed\ncli_auth_credentials_store = "file"\n',
  ]) {
    await fs.writeFile(path.join(home, "config.toml"), config);
    await assert.rejects(codexAuthArgs({ CODEX_HOME: home }), /couldn't verify/, config);
  }
});
