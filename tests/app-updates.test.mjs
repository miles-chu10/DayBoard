import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { EventEmitter } from "node:events";
import path from "node:path";
import test from "node:test";

import { build } from "esbuild";
import { loadTs } from "./helpers/load-ts.mjs";

const root = new URL("..", import.meta.url).pathname;
const bundle = await build({
  entryPoints: [path.join(root, "main/services/app-updates.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  logLevel: "silent",
});
const { createAppUpdates } = await import(
  `data:text/javascript;base64,${Buffer.from(bundle.outputFiles[0].text).toString("base64")}`
);
const gateBundle = await build({
  entryPoints: [path.join(root, "main/services/runtime-activity.ts")],
  bundle: true,
  format: "esm",
  platform: "node",
  write: false,
  logLevel: "silent",
});
const { createUpdatePrompt } = await loadTs("main/services/update-prompt.ts");
let gateSequence = 0;
async function loadGate() {
  const source = `${gateBundle.outputFiles[0].text}\n// instance ${gateSequence++}`;
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

class FakeUpdater extends EventEmitter {
  calls = { check: 0, download: 0, install: 0, feed: [] };
  autoDownload = true;
  autoInstallOnAppQuit = true;
  allowPrerelease = false;
  allowDowngrade = true;
  version = "1.3.0-beta.2";
  checkOutcome = "available";
  downloadOutcome = "success";
  installOutcome = "success";

  setFeedURL(feed) {
    this.calls.feed.push(feed);
  }

  async checkForUpdates() {
    this.calls.check++;
    if (this.checkOutcome instanceof Promise) return this.checkOutcome;
    if (this.checkOutcome === "error") throw new Error("check failed");
    if (this.checkOutcome === "no-result") return null;
    const isUpdateAvailable = this.checkOutcome === "available";
    this.emit(isUpdateAvailable ? "update-available" : "update-not-available", {
      version: this.version,
    });
    return { isUpdateAvailable, updateInfo: { version: this.version } };
  }

  async downloadUpdate() {
    this.calls.download++;
    if (this.downloadOutcome === "error") throw new Error("download failed");
    if (this.downloadOutcome instanceof Promise) return this.downloadOutcome;
    this.emit("download-progress", { percent: 47 });
    if (this.downloadOutcome === "success")
      this.emit("update-downloaded", { version: this.version });
    return ["/fake/update.zip"];
  }

  quitAndInstall() {
    this.calls.install++;
    if (this.installOutcome === "error") throw new Error("native install rejected");
  }
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(condition) {
  for (let attempt = 0; attempt < 200 && !condition(); attempt++) await sleep(2);
  assert.ok(condition());
}

function fixture(overrides = {}) {
  const updater = new FakeUpdater();
  let loads = 0;
  let drains = 0;
  let resumes = 0;
  const changes = [];
  const options = {
    isOfficialRelease: true,
    isPackaged: true,
    isDemo: () => false,
    currentVersion: "1.3.0-beta.1",
    loadUpdater: async () => {
      loads++;
      return updater;
    },
    prepareForInstall: async () => {
      drains++;
    },
    resumeAfterInstallFailure: () => {
      resumes++;
    },
    onChange: (state) => changes.push(state),
    ...overrides,
  };
  const service = createAppUpdates(options);
  return {
    service,
    updater,
    changes,
    get loads() {
      return loads;
    },
    get drains() {
      return drains;
    },
    get resumes() {
      return resumes;
    },
  };
}

test("source, preview, and demo builds never load or call the updater", async () => {
  for (const override of [
    { isOfficialRelease: false },
    { isPackaged: false },
    { isDemo: () => true },
  ]) {
    const item = fixture({ ...override, automaticDelayMs: 0 });
    for (const action of ["status", "check", "download", "install"]) {
      assert.equal((await item.service[action]()).phase, "unavailable");
    }
    item.service.startAutomatic();
    await sleep(5);
    assert.match(item.service.status().message, /official DayBoard downloads/);
    assert.equal(item.loads, 0);
    assert.deepEqual(item.updater.calls, { check: 0, download: 0, install: 0, feed: [] });
  }
});

test("official checks use fixed GitHub feed and install-on-quit, prerelease-safe settings", async () => {
  const item = fixture();
  assert.equal(item.service.status().phase, "idle");
  const state = await item.service.check();
  assert.equal(state.phase, "available");
  assert.equal(state.availableVersion, "1.3.0-beta.2");
  assert.equal(item.updater.autoDownload, false);
  assert.equal(item.updater.autoInstallOnAppQuit, true);
  assert.equal(item.updater.allowPrerelease, true);
  assert.equal(item.updater.allowDowngrade, false);
  assert.deepEqual(item.updater.calls.feed, [
    { provider: "github", owner: "miles-chu10", repo: "dayboard" },
  ]);
  assert.equal(item.updater.calls.download, 0);
  assert.equal(item.updater.calls.install, 0);
  assert.equal(item.loads, 1);
});

test("stable versions do not request prereleases; no update and errors are reported", async () => {
  const item = fixture({ currentVersion: "1.3.0" });
  item.updater.checkOutcome = "none";
  assert.equal((await item.service.check()).phase, "up-to-date");
  assert.equal(item.updater.allowPrerelease, false);
  item.updater.checkOutcome = "error";
  const failed = await item.service.check();
  assert.equal(failed.phase, "error");
  assert.match(failed.error, /check failed/);
  item.updater.checkOutcome = "no-result";
  assert.match((await item.service.check()).error, /unavailable/);
});

test("update channels ignore hyphens in SemVer build metadata", async () => {
  for (const [currentVersion, allowPrerelease] of [
    ["1.3.0", false],
    ["1.3.0+build-local", false],
    ["1.3.0-beta.1", true],
    ["1.3.0-beta.1+build-local", true],
  ]) {
    const item = fixture({ currentVersion });
    await item.service.check();
    assert.equal(item.updater.allowPrerelease, allowPrerelease, currentVersion);
    assert.equal(item.updater.allowDowngrade, false, currentVersion);
  }
});

test("concurrent checks deduplicate and timed-out checks cannot start another request", async () => {
  const waiting = deferred();
  const item = fixture({ checkTimeoutMs: 5 });
  item.updater.checkOutcome = waiting.promise;
  const first = item.service.check();
  const second = item.service.check();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(item.updater.calls.check, 1);
  const timedOut = await first;
  assert.equal(timedOut.phase, "error");
  assert.match(timedOut.error, /timed out/);
  assert.equal((await item.service.check()).phase, "error");
  assert.equal(item.updater.calls.check, 1);
  waiting.resolve({ isUpdateAvailable: true, updateInfo: { version: item.updater.version } });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(item.service.status().phase, "error");
});

test("concurrent downloads deduplicate and a timed-out download cannot be installed", async () => {
  const waiting = deferred();
  const item = fixture({ downloadTimeoutMs: 5 });
  await item.service.check();
  item.updater.downloadOutcome = waiting.promise;
  const first = item.service.download();
  const second = item.service.download();
  assert.equal(first, second);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(item.updater.calls.download, 1);
  assert.match((await first).error, /timed out/);
  assert.equal((await item.service.install()).phase, "error");
  assert.equal(item.updater.calls.install, 0);
  item.updater.emit("update-downloaded", { version: item.updater.version });
  assert.equal(item.service.status().phase, "error");
  waiting.resolve(["/fake/update.zip"]);
  await new Promise((resolve) => setImmediate(resolve));
});

test("a download that finishes after its timeout is offered for restart", async () => {
  const waiting = deferred();
  const item = fixture({ downloadTimeoutMs: 5 });
  await item.service.check();
  item.updater.downloadUpdate = async function () {
    this.calls.download++;
    await waiting.promise;
    this.emit("update-downloaded", { version: this.version });
    return [];
  };
  assert.match((await item.service.download()).error, /timed out/);
  waiting.resolve();
  await until(() => item.service.status().phase === "downloaded");
  assert.equal(item.service.status().error, null);
  assert.equal((await item.service.install()).phase, "installing");
  assert.equal(item.updater.calls.install, 1);
});

test("a download that fails after its timeout stays failed", async () => {
  const waiting = deferred();
  const item = fixture({ downloadTimeoutMs: 5 });
  await item.service.check();
  item.updater.downloadOutcome = waiting.promise;
  assert.match((await item.service.download()).error, /timed out/);
  waiting.reject(new Error("Squirrel.Mac rejected the update"));
  await sleep(10);
  assert.equal(item.service.status().phase, "error");
  assert.equal((await item.service.install()).phase, "error");
  assert.equal(item.updater.calls.install, 0);
});

test("download reports progress and requires its completion event", async () => {
  const item = fixture();
  assert.equal((await item.service.download()).phase, "idle");
  await item.service.check();
  assert.equal((await item.service.download()).phase, "downloaded");
  assert.ok(
    item.changes.some((state) => state.phase === "downloading" && state.progressPercent === 47),
  );
  assert.equal(item.updater.calls.download, 1);

  const incomplete = fixture();
  incomplete.updater.downloadOutcome = "no-event";
  await incomplete.service.check();
  const failed = await incomplete.service.download();
  assert.equal(failed.phase, "error");
  assert.match(failed.error, /did not verify/);
  assert.equal((await incomplete.service.install()).phase, "error");
  assert.equal(incomplete.updater.calls.install, 0);
});

test("failed downloads and updater error events cannot unlock install", async () => {
  const item = fixture();
  await item.service.check();
  item.updater.downloadOutcome = "error";
  assert.match((await item.service.download()).error, /download failed/);
  assert.equal((await item.service.install()).phase, "error");
  assert.equal(item.updater.calls.install, 0);

  const eventItem = fixture();
  await eventItem.service.check();
  const waiting = deferred();
  eventItem.updater.downloadOutcome = waiting.promise;
  const download = eventItem.service.download();
  eventItem.updater.emit("error", new Error("signature rejected"));
  waiting.resolve([]);
  assert.match((await download).error, /signature rejected/);
  assert.equal(eventItem.updater.calls.install, 0);
});

test("install runs save drain first and does not quit on drain failure", async () => {
  const item = fixture({
    prepareForInstall: async () => {
      throw new Error("pending writes");
    },
  });
  await item.service.check();
  await item.service.download();
  const blocked = await item.service.install();
  assert.equal(blocked.phase, "downloaded");
  assert.match(blocked.error, /pending writes/);
  assert.equal(item.resumes, 1);
  assert.equal(item.updater.calls.install, 0);

  const success = fixture();
  assert.equal((await success.service.install()).phase, "idle");
  await success.service.check();
  assert.equal((await success.service.install()).phase, "available");
  await success.service.download();
  const installed = await success.service.install();
  assert.equal(installed.phase, "installing");
  assert.equal(success.drains, 1);
  assert.equal(success.updater.calls.install, 1);
  assert.equal((await success.service.install()).phase, "installing");
  assert.equal(success.updater.calls.install, 1);
});

test("one Install and Relaunch click takes an offered update all the way to the installer", async () => {
  let prompt;
  const item = fixture({ onChange: (state) => prompt?.onStateChange(state) });
  let open = false;
  prompt = createUpdatePrompt({
    updates: item.service,
    preferences: { read: async () => ({ automaticDownload: false, skippedVersion: null }) },
    window: {
      show: () => (open = true),
      close: () => (open = false),
      isOpen: () => open,
    },
    onInstallRequested: () => {},
  });
  await prompt.checkNow();
  await until(() => prompt.windowState()?.mode === "prompt");
  await prompt.installNow();
  assert.equal(item.service.status().phase, "installing");
  assert.equal(item.updater.calls.install, 1);
});

test("an install that could not start is reported", async () => {
  const failures = [];
  const item = fixture({
    prepareForInstall: async () => {
      throw new Error("still working");
    },
    onInstallFailed: (error) => failures.push(error.message),
  });
  await item.service.check();
  await item.service.download();
  await item.service.install();
  assert.deepEqual(failures, ["still working"]);
});

test("preparing blocks update actions and failed save drain unfreezes app operations", async () => {
  const gate = await loadGate();
  const waiting = deferred();
  const item = fixture({
    prepareForInstall: async () => {
      await gate.pauseAndDrainAppOperations();
      await waiting.promise;
      throw new Error("save failed");
    },
    resumeAfterInstallFailure: gate.resumeAppOperations,
  });
  await item.service.check();
  await item.service.download();
  const install = item.service.install();
  assert.equal(item.service.status().phase, "preparing");
  assert.equal((await item.service.check()).phase, "preparing");
  assert.equal((await item.service.download()).phase, "preparing");
  await new Promise((resolve) => setImmediate(resolve));
  await assert.rejects(
    gate.runAppOperation(() => "unexpected"),
    /preparing to install/,
  );
  waiting.resolve();
  assert.equal((await install).phase, "downloaded");
  assert.equal(item.updater.calls.install, 0);
  assert.equal(await gate.runAppOperation(() => "usable"), "usable");
  assert.ok(item.changes.some((state) => state.phase === "preparing"));
});

test("an update macOS rejects while installing can be checked again, and the app stays usable", async () => {
  const gate = await loadGate();
  const waiting = deferred();
  let signal;
  const preparing = fixture({
    prepareForInstall: async (given) => {
      signal = given;
      await waiting.promise;
      await gate.pauseAndDrainAppOperations();
    },
    resumeAfterInstallFailure: gate.resumeAppOperations,
  });
  await preparing.service.check();
  await preparing.service.download();
  const pending = preparing.service.install();
  await until(() => signal);
  preparing.updater.emit("error", new Error("native verification failed"));
  assert.equal(signal.aborted, true);
  waiting.resolve();
  const recovered = await pending;
  assert.equal(recovered.phase, "error");
  assert.match(recovered.error, /native verification failed/);
  assert.equal(preparing.updater.calls.install, 0);
  assert.equal(await gate.runAppOperation(() => "usable"), "usable");
  assert.equal((await preparing.service.check()).phase, "available");

  const installing = fixture({
    prepareForInstall: () => gate.pauseAndDrainAppOperations(),
    resumeAfterInstallFailure: gate.resumeAppOperations,
  });
  await installing.service.check();
  await installing.service.download();
  assert.equal((await installing.service.install()).phase, "installing");
  await assert.rejects(
    gate.runAppOperation(() => "unexpected"),
    /preparing to install/,
  );
  installing.updater.emit("error", new Error("native verification failed"));
  assert.equal(installing.service.status().phase, "error");
  assert.match(installing.service.status().error, /native verification failed/);
  assert.equal(await gate.runAppOperation(() => "usable"), "usable");
  assert.equal((await installing.service.check()).phase, "available");
});

test("a download is ready only once macOS has staged it", async () => {
  const native = new EventEmitter();
  const item = fixture({ nativeUpdater: async () => native });
  await item.service.check();
  const download = item.service.download();
  await until(() => item.updater.calls.download === 1);
  await sleep(5);
  assert.equal(item.service.status().phase, "downloading");
  native.emit("update-downloaded");
  assert.equal((await download).phase, "downloaded");
  assert.equal(native.listenerCount("update-downloaded") + native.listenerCount("error"), 0);
});

test("a download macOS rejects while staging fails instead of offering an install", async () => {
  const native = new EventEmitter();
  const item = fixture({ nativeUpdater: async () => native });
  native.on("error", (error) => item.updater.emit("error", error));
  await item.service.check();
  const download = item.service.download();
  await until(() => item.updater.calls.download === 1);
  await sleep(5);
  native.emit("error", new Error("code signature invalid"));
  const state = await download;
  assert.equal(state.phase, "error");
  assert.match(state.error, /code signature invalid/);
});

test("a download macOS never confirms is not offered, since installing it would hang", async () => {
  const item = fixture({ nativeUpdater: async () => new EventEmitter(), downloadTimeoutMs: 20 });
  await item.service.check();
  assert.equal((await item.service.download()).phase, "error");
  assert.equal((await item.service.install()).phase, "error");
  assert.equal(item.updater.calls.install, 0);
});

test("an update macOS rejects after the download timed out is not offered", async () => {
  const native = new EventEmitter();
  const item = fixture({ nativeUpdater: async () => native, downloadTimeoutMs: 20 });
  native.on("error", (error) => item.updater.emit("error", error));
  await item.service.check();
  assert.equal((await item.service.download()).phase, "error");
  native.emit("error", new Error("code signature invalid"));
  await sleep(5);
  assert.equal(item.service.status().phase, "error");
  assert.match(item.service.status().error, /code signature invalid/);
});

test("synchronous native install rejection resumes app use without a second quit", async () => {
  const gate = await loadGate();
  const item = fixture({
    prepareForInstall: () => gate.pauseAndDrainAppOperations(),
    resumeAfterInstallFailure: gate.resumeAppOperations,
  });
  await item.service.check();
  await item.service.download();
  item.updater.installOutcome = "error";
  const failed = await item.service.install();
  assert.equal(failed.phase, "downloaded");
  assert.match(failed.error, /native install rejected/);
  assert.equal(item.updater.calls.install, 1);
  assert.equal(await gate.runAppOperation(() => "usable"), "usable");
});

test("concurrent install requests share one save drain and installer call", async () => {
  const waiting = deferred();
  let drains = 0;
  const item = fixture({
    prepareForInstall: async () => {
      drains++;
      await waiting.promise;
    },
  });
  await item.service.check();
  await item.service.download();
  const first = item.service.install();
  const second = item.service.install();
  assert.equal(first, second);
  assert.equal(item.updater.calls.install, 0);
  waiting.resolve();
  assert.equal((await first).phase, "installing");
  assert.equal(drains, 1);
  assert.equal(item.updater.calls.install, 1);
});

test("automatic updates check after launch, download what they find, and never install", async () => {
  const item = fixture({ automaticDelayMs: 1, automaticIntervalMs: 2 });
  const stop = item.service.startAutomatic();
  await until(() => item.service.status().phase === "downloaded");
  await sleep(20);
  stop();
  assert.equal(item.updater.calls.check, 1);
  assert.equal(item.updater.calls.download, 1);
  assert.equal(item.updater.calls.install, 0);
  assert.equal(item.drains, 0);
  assert.match(item.service.status().message, /installs when you restart or quit/);
});

test("automatic checks repeat on their interval and stop when asked", async () => {
  const item = fixture({ automaticDelayMs: 1, automaticIntervalMs: 2 });
  item.updater.checkOutcome = "none";
  const stop = item.service.startAutomatic();
  await until(() => item.updater.calls.check >= 3);
  stop();
  const checks = item.updater.calls.check;
  await sleep(20);
  assert.equal(item.updater.calls.check, checks);
  assert.equal(item.updater.calls.download, 0);
  assert.equal(item.service.status().phase, "up-to-date");
});

test("a failed background check retries on the next interval", async () => {
  const item = fixture({ automaticDelayMs: 1, automaticIntervalMs: 2 });
  item.updater.checkOutcome = "error";
  const stop = item.service.startAutomatic();
  await until(() => item.service.status().phase === "error");
  item.updater.checkOutcome = "available";
  await until(() => item.service.status().phase === "downloaded");
  stop();
  assert.equal(item.updater.calls.download, 1);
});

test("a staged update the system rejects cannot be installed", async () => {
  const item = fixture();
  await item.service.check();
  await item.service.download();
  item.updater.emit("error", new Error("code signature rejected"));
  const failed = item.service.status();
  assert.equal(failed.phase, "error");
  assert.match(failed.error, /code signature rejected/);
  assert.equal((await item.service.install()).phase, "error");
  assert.equal(item.updater.calls.install, 0);
  assert.equal((await item.service.check()).phase, "available");
});

test("restart stays unavailable until Squirrel.Mac has staged the download", async () => {
  const staging = deferred();
  const item = fixture();
  await item.service.check();
  item.updater.downloadUpdate = async function () {
    this.calls.download++;
    this.emit("update-downloaded", { version: this.version });
    await staging.promise;
    return [];
  };
  const download = item.service.download();
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(item.service.status().phase, "downloading");
    assert.equal((await item.service.install()).phase, "downloading");
    assert.equal(item.updater.calls.install, 0);
  } finally {
    // Settling the download clears its timeout, so a failure here cannot hang the run.
    staging.resolve();
  }
  assert.equal((await download).phase, "downloaded");
  assert.equal((await item.service.install()).phase, "installing");
  assert.equal(item.updater.calls.install, 1);
});

test("a declined background download leaves the update available and checks again", async () => {
  const asked = [];
  const item = fixture({
    automaticDelayMs: 1,
    automaticIntervalMs: 2,
    shouldDownloadAutomatically: async (version) => {
      asked.push(version);
      return false;
    },
  });
  const stop = item.service.startAutomatic();
  await until(() => item.updater.calls.check >= 3);
  stop();
  assert.equal(item.updater.calls.download, 0);
  assert.equal(item.service.status().phase, "available");
  assert.ok(asked.length >= 2);
  assert.ok(asked.every((version) => version === "1.3.0-beta.2"));
});

test("an approved background download proceeds as before", async () => {
  const item = fixture({
    automaticDelayMs: 1,
    automaticIntervalMs: 50,
    shouldDownloadAutomatically: () => true,
  });
  const stop = item.service.startAutomatic();
  await until(() => item.service.status().phase === "downloaded");
  stop();
  assert.equal(item.updater.calls.download, 1);
});
