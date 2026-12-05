import { test } from "@playwright/test";
import type { Reporter, TestCase, TestResult } from "@playwright/test/reporter";

const annotationType = "_dayboard-electron-timing";
const phases = ["launchMs", "windowReadyMs", "teardownMs"] as const;
type Phase = (typeof phases)[number];
type Timings = Partial<Record<Phase, number>>;

export function startElectronTiming() {
  if (process.env.DAYBOARD_E2E_TIMINGS !== "1") return;

  const annotation = { type: annotationType, description: "{}" };
  test.info().annotations.push(annotation);
  const timings: Timings = {};
  const started = performance.now();
  let launchedAt = started;
  const record = (phase: Phase, duration: number) => {
    timings[phase] = duration;
    annotation.description = JSON.stringify(timings);
  };
  return {
    launched() {
      launchedAt = performance.now();
      record("launchMs", launchedAt - started);
    },
    windowReady() {
      record("windowReadyMs", performance.now() - launchedAt);
    },
    startTeardown() {
      const closingAt = performance.now();
      return () => record("teardownMs", performance.now() - closingAt);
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
        startupTestTimePct: share(startupMs),
      }),
    );
  }
}
