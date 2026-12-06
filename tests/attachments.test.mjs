import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test, { after, beforeEach } from "node:test";
import { fileURLToPath, URL } from "node:url";
import { build } from "esbuild";

const temporary = await mkdtemp(path.join(tmpdir(), "dayboard-attachments-fixtures-"));
after(() => rm(temporary, { recursive: true, force: true }));
const root = fileURLToPath(new URL("../", import.meta.url));
const outside = path.join(temporary, "outside");
const picked = path.join(temporary, "picked");
const pickedAlias = path.join(temporary, "pickedAlias");

await mkdir(path.join(outside, "dir"), { recursive: true });
await mkdir(picked, { recursive: true });
await writeFile(path.join(outside, "secret.txt"), "OUTSIDE-SECRET-TEXT");
await writeFile(path.join(outside, "dir", "nested.txt"), "outside nested text");
await writeFile(path.join(picked, "readme.md"), "inside readme text");
await symlink(path.join(outside, "secret.txt"), path.join(picked, "NOTES.md"));
await symlink(path.join(outside, "dir"), path.join(picked, "linked"));
await symlink(picked, pickedAlias);

globalThis.__attachFixture = { paths: [] };

const result = await build({
  entryPoints: [path.join(root, "main/services/ai/attachments.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  external: ["node:*"],
  write: false,
  logLevel: "silent",
  plugins: [
    {
      name: "attachments-platform-fixture",
      setup(api) {
        api.onResolve({ filter: /platform\/index\.js$/ }, () => ({
          path: "platform",
          namespace: "fixture",
        }));
        api.onLoad({ filter: /^platform$/, namespace: "fixture" }, () => ({
          contents:
            "export const dialog = { showOpenDialog: async () => ({ canceled: false, filePaths: globalThis.__attachFixture.paths }) };",
          loader: "js",
        }));
      },
    },
  ],
});
const modulePath = path.join(temporary, "attachments.mjs");
await writeFile(modulePath, result.outputFiles[0].text);
const attachments = await import(modulePath);

beforeEach(() => attachments.clearAttachmentPicks());

async function attachmentContextFor(paths) {
  globalThis.__attachFixture.paths = paths;
  const picks = await attachments.pickAttachments();
  return attachments.attachmentContext(picks.map(({ id }) => id));
}

test("folder attachments omit symlinked files and directories", async () => {
  const context = await attachmentContextFor([picked]);

  assert.match(context, /inside readme text/);
  assert.match(context, /readme\.md/);
  for (const forbidden of ["OUTSIDE-SECRET-TEXT", "NOTES.md", "linked", "nested.txt"]) {
    assert.ok(!context.includes(forbidden), `unexpected attachment content: ${forbidden}`);
  }
});

test("folder attachments work when the selected root is a symlink", async () => {
  const context = await attachmentContextFor([pickedAlias]);

  assert.match(context, /inside readme text/);
  assert.ok(!context.includes("OUTSIDE-SECRET-TEXT"));
});

test("single-file attachments still include their contents", async () => {
  const context = await attachmentContextFor([path.join(outside, "secret.txt")]);

  assert.match(context, /OUTSIDE-SECRET-TEXT/);
});
