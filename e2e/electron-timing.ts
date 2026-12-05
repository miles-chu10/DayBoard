import { test } from "@playwright/test";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

const annotationType = "_dayboard-electron-timing";
const readyPhases = [
  "profileVerificationMs",
  "firstWindowMs",
  "domContentLoadedMs",
  "contentMountedMs",
  "postMountFrameMs",
] as const;
const teardownPhases = ["appCloseMs", "profileRemovalMs"] as const;
const phases = [
  "launchMs",
  "windowReadyMs",
  "teardownMs",
  ...readyPhases,
  ...teardownPhases,
] as const;
export type ReadyPhase = (typeof readyPhases)[number];
type Phase = (typeof phases)[number];
type Timings = Partial<Record<Phase, number>>;

export function startElectronTiming() {
  if (process.env.DAYBOARD_E2E_TIMINGS !== "1") return;

  const annotation = { type: annotationType, description: "{}" };
  test.info().annotations.push(annotation);
  const timings: Timings = {};
  const started = performance.now();
  let launchedAt = started;
  let lastReadyCheckpoint = started;
  const record = (phase: Phase, duration: number) => {
    timings[phase] = duration;
    annotation.description = JSON.stringify(timings);
  };
  return {
    launched() {
      launchedAt = performance.now();
      lastReadyCheckpoint = launchedAt;
      record("launchMs", launchedAt - started);
    },
    readyCheckpoint(phase: ReadyPhase) {
      const now = performance.now();
      record(phase, now - lastReadyCheckpoint);
      lastReadyCheckpoint = now;
    },
    windowReady() {
      record("windowReadyMs", performance.now() - launchedAt);
    },
    startTeardown() {
      const closingAt = performance.now();
      let removingAt: number | undefined;
      return {
        appClosed() {
          record("appCloseMs", performance.now() - closingAt);
        },
        startProfileRemoval() {
          removingAt = performance.now();
        },
        finish() {
          const now = performance.now();
          if (removingAt !== undefined) record("profileRemovalMs", now - removingAt);
          record("teardownMs", now - closingAt);
        },
      };
    },
  };
}

function summarize(samples: number[]) {
  const sorted = samples.sort((a, b) => a - b);
  const count = sorted.length;
  return {
    count,
    total: sorted.reduce((total, ms) => total + ms, 0),
    median: count
      ? (sorted[Math.floor((count - 1) / 2)] + sorted[Math.floor(count / 2)]) / 2
      : null,
    p90: count ? sorted[Math.ceil(count * 0.9) - 1] : null,
  };
}

const round = (ms: number) => Math.round(ms * 100) / 100;

export default class ElectronTimingReporter implements Reporter {
  private launches: Timings[] = [];
  private testMs = 0;

  printsToStdio() {
    return true;
  }

  onTestEnd(testCase: TestCase, result: TestResult) {
    this.testMs += result.duration;
    let launch = 0;
    for (const annotation of result.annotations) {
      if (annotation.type !== annotationType || annotation.description === undefined) continue;
      const sample = JSON.parse(annotation.description) as Timings;
      this.launches.push(sample);
      console.log(
        "E2E_ELECTRON_TIMING",
        JSON.stringify({
          test: testCase.titlePath().filter(Boolean).join(" › "),
          retry: result.retry,
          launch: ++launch,
          ...Object.fromEntries(
            phases.map((phase) => [phase, sample[phase] == null ? null : round(sample[phase])]),
          ),
        }),
      );
    }
  }

  onEnd() {
    const share = (ms: number) => (this.testMs ? round((ms / this.testMs) * 100) : null);
    const phaseSummary = (phase: Phase) => {
      const { count, total, median, p90 } = summarize(
        this.launches.flatMap((sample) => sample[phase] ?? []),
      );
      return {
        count,
        totalMs: round(total),
        medianMs: median == null ? null : round(median),
        p90Ms: p90 == null ? null : round(p90),
        testTimePct: share(total),
      };
    };
    const startupMs = this.launches.reduce(
      (total, sample) => total + (sample.launchMs ?? 0) + (sample.windowReadyMs ?? 0),
      0,
    );
    console.log(
      "E2E_ELECTRON_TIMING_SUMMARY",
      JSON.stringify({
        launchAttempts: this.launches.length,
        testMs: this.testMs,
        launch: phaseSummary("launchMs"),
        windowReady: phaseSummary("windowReadyMs"),
        teardown: phaseSummary("teardownMs"),
        readyPhases: Object.fromEntries(readyPhases.map((phase) => [phase, phaseSummary(phase)])),
        teardownPhases: Object.fromEntries(
          teardownPhases.map((phase) => [phase, phaseSummary(phase)]),
        ),
        startupTestTimePct: share(startupMs),
      }),
    );
  }
}
