import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

import { loadTs } from "./helpers/load-ts.mjs";

const electronStub = {
  name: "electron-stub",
  setup(build) {
    build.onResolve({ filter: /^electron$/ }, () => ({ path: "electron", namespace: "stub" }));
    build.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export const app = { getPath: () => globalThis.__logsDirectory };",
    }));
  },
};

test("a log file that can't be written never crashes the app, and logging resumes", async (t) => {
  const directory = await mkdtemp(path.join(tmpdir(), "dayboard-logger-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  t.mock.method(console, "info", () => {});
  globalThis.__logsDirectory = directory;
  const file = path.join(directory, "dayboard.log");
  const { logger } = await loadTs("main/platform/logger.ts", [electronStub]);

  await mkdir(file);
  logger.info("test", "blocked");
  await new Promise((resolve) => setTimeout(resolve, 100));

  await rm(file, { recursive: true });
  logger.info("test", "written");
  await new Promise((resolve) => setTimeout(resolve, 100));
  assert.match(await readFile(file, "utf8"), /"message":"written"/);
});
