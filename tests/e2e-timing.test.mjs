import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

test("Electron timing reporter counts repeated launches and labels missing phases", async () => {
  const directory = await mkdtemp(path.join(tmpdir(), "dayboard-e2e-timing-"));
  try {
    const playwright = path.join(root, "node_modules/@playwright/test");
    const timing = path.join(root, "e2e/electron-timing.ts");
    await writeFile(
      path.join(directory, "playwright.config.cjs"),
      `module.exports = { reporter: [[${JSON.stringify(timing)}]] };`,
    );
    await writeFile(
      path.join(directory, "timing.spec.mjs"),
      `
      import { test } from ${JSON.stringify(pathToFileURL(path.join(playwright, "index.mjs")).href)};
      import { startElectronTiming } from ${JSON.stringify(pathToFileURL(timing).href)};
      test("launches twice", () => {
        const first = startElectronTiming();
        first.launched();
        first.readyCheckpoint("profileVerificationMs");
        first.readyCheckpoint("firstWindowMs");
        first.readyCheckpoint("domContentLoadedMs");
        first.readyCheckpoint("contentMountedMs");
        first.readyCheckpoint("postMountFrameMs");
        first.windowReady();
        const teardown = first.startTeardown();
        teardown.appClosed();
        teardown.startProfileRemoval();
        teardown.finish();
        startElectronTiming();
      });
      test.skip("skipped test", () => startElectronTiming());
      `,
    );
    const result = spawnSync(process.execPath, [path.join(playwright, "cli.js"), "test"], {
      cwd: directory,
      env: { ...process.env, DAYBOARD_E2E_TIMINGS: "1" },
      encoding: "utf8",
    });
    assert.equal(result.status, 0, result.stdout + result.stderr);
    const lines = result.stdout.split("\n");
    const records = (prefix) =>
      lines
        .filter((line) => line.startsWith(prefix))
        .map((line) => JSON.parse(line.slice(prefix.length)));
    const [first, second, ...rest] = records("E2E_ELECTRON_TIMING ");
    assert.equal(rest.length, 0);
    assert.match(first.test, /launches twice$/);
    assert.equal(first.launch, 1);
    for (const phase of ["launchMs", "windowReadyMs", "teardownMs"]) {
      assert.equal(typeof first[phase], "number");
      assert.equal(second[phase], null);
    }
    assert.equal(second.launch, 2);
    const summaries = records("E2E_ELECTRON_TIMING_SUMMARY ");
    assert.equal(summaries.length, 1);
    const [summary] = summaries;
    assert.equal(summary.launchAttempts, 2);
    for (const [phase, elapsed] of [
      ["launch", "launchMs"],
      ["windowReady", "windowReadyMs"],
      ["teardown", "teardownMs"],
    ]) {
      assert.equal(summary[phase].count, 1);
      assert.equal(summary[phase].totalMs, first[elapsed]);
      assert.equal(summary[phase].medianMs, first[elapsed]);
      assert.equal(summary[phase].p90Ms, first[elapsed]);
    }
    for (const phases of [summary.readyPhases, summary.teardownPhases]) {
      for (const [phase, stats] of Object.entries(phases)) {
        assert.equal(typeof first[phase], "number");
        assert.equal(second[phase], null);
        assert.equal(stats.count, 1);
        assert.equal(stats.totalMs, first[phase]);
        assert.equal(stats.medianMs, first[phase]);
        assert.equal(stats.p90Ms, first[phase]);
      }
    }
    assert.equal(Object.keys(summary.readyPhases).length, 5);
    assert.equal(Object.keys(summary.teardownPhases).length, 2);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
