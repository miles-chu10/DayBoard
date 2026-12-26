import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

test("only a development run loads its windows from the dev server", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "dayboard-window-"));
  const previous = process.env.ELECTRON_RENDERER_URL;
  t.after(async () => {
    if (previous === undefined) delete process.env.ELECTRON_RENDERER_URL;
    else process.env.ELECTRON_RENDERER_URL = previous;
    await rm(directory, { recursive: true, force: true });
  });
  const outfile = path.join(directory, "window.mjs");
  await build({
    entryPoints: [fileURLToPath(new URL("../main/window.ts", import.meta.url))],
    bundle: true,
    platform: "node",
    format: "esm",
    outfile,
    logLevel: "silent",
    plugins: [
      {
        name: "stubs",
        setup(build) {
          build.onResolve({ filter: /^(electron|\.)/ }, (args) =>
            args.kind === "entry-point" || args.path.endsWith("window-policy.js")
              ? undefined
              : { path: args.path, namespace: "stub" },
          );
          build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
            contents: "module.exports = { app: globalThis.__windowApp };",
          }));
        },
      },
    ],
  });
  globalThis.__windowApp = { isPackaged: false };
  const { entryUrl } = await import(outfile);
  process.env.ELECTRON_RENDERER_URL = "http://localhost:5173/";
  assert.equal(entryUrl("main-window.html"), "http://localhost:5173/main-window.html");
  globalThis.__windowApp.isPackaged = true;
  assert.match(entryUrl("main-window.html"), /^file:.*main-window\.html$/);
});
