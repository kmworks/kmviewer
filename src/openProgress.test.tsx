import { expect, test } from "nsh/test";
import { formatBytes, type OpeningStatus, openStageLabel, reduceOpenProgress } from "./openProgress";

function fold(events: Parameters<typeof reduceOpenProgress>[1][]): OpeningStatus[] {
  const out: OpeningStatus[] = [];
  let cur: OpeningStatus | null = null;
  for (const e of events) {
    cur = reduceOpenProgress(cur, e);
    out.push(cur);
  }
  return out;
}

function expectClose(actual: number | null, expected: number): void {
  expect(actual !== null && Math.abs(actual - expected) < 1e-9).toBe(true);
}

test("network copy owns 0–85%, then read and layout follow without regressing", () => {
  const steps = fold([
    { stage: "copy", bytesDone: 0, bytesTotal: 200 },
    { stage: "copy", bytesDone: 100, bytesTotal: 200 },
    { stage: "copy", bytesDone: 200, bytesTotal: 200 },
    { stage: "read", bytesDone: 100, bytesTotal: 200 },
    { stage: "read", bytesDone: 200, bytesTotal: 200 },
    { stage: "layout" },
  ]);
  expect(steps[0].fraction).toBe(0);
  expectClose(steps[1].fraction, 0.425);
  expectClose(steps[2].fraction, 0.85);
  expectClose(steps[3].fraction, 0.9);
  expectClose(steps[4].fraction, 0.95);
  expect(steps[5].fraction).toBe(null);
  expect(steps.every((s) => s.copied)).toBe(true);
  expect(steps[5].stage).toBe("layout");
  expect(steps[5].bytesDone).toBe(null);
});

test("local reads fill 0–70% and sequential archive scans fill the rest", () => {
  const steps = fold([
    { stage: "read", bytesDone: 50, bytesTotal: 100 },
    { stage: "read", bytesDone: 100, bytesTotal: 100 },
    { stage: "index", bytesDone: 500, bytesTotal: 1000 },
    { stage: "index", bytesDone: 1000, bytesTotal: 1000 },
  ]);
  expect(steps.map((s) => s.copied)).toEqual([false, false, false, false]);
  expectClose(steps[0].fraction, 0.35);
  expectClose(steps[1].fraction, 0.7);
  expectClose(steps[2].fraction, 0.85);
  expectClose(steps[3].fraction, 1);
});

test("indeterminate scans and out-of-order byte counts never move the bar backwards", () => {
  const steps = fold([
    { stage: "index" },
    { stage: "copy", bytesDone: 150, bytesTotal: 200 },
    { stage: "copy", bytesDone: 50, bytesTotal: 200 },
    { stage: "copy", bytesDone: 999, bytesTotal: 200 },
  ]);
  expect(steps[0].fraction).toBe(null);
  expectClose(steps[1].fraction, 0.6375);
  expectClose(steps[2].fraction, 0.6375);
  expectClose(steps[3].fraction, 0.85);

  const zeroTotal = reduceOpenProgress(null, { stage: "read", bytesDone: 0, bytesTotal: 0 });
  expect(zeroTotal.fraction).toBe(null);
});

test("stage labels and byte formatting read naturally", () => {
  expect(openStageLabel(null)).toBe("Opening…");
  expect(openStageLabel("copy")).toBe("Copying from network…");
  expect(openStageLabel("read")).toBe("Reading file…");
  expect(openStageLabel("index")).toBe("Indexing archive…");
  expect(openStageLabel("layout")).toBe("Typesetting book…");

  expect(formatBytes(0)).toBe("0 B");
  expect(formatBytes(512)).toBe("512 B");
  expect(formatBytes(2048)).toBe("2.0 KB");
  expect(formatBytes(64 * 1024)).toBe("64 KB");
  expect(formatBytes(5.25 * 1024 * 1024)).toBe("5.3 MB");
  expect(formatBytes(1.5 * 1024 * 1024 * 1024)).toBe("1.5 GB");
  expect(formatBytes(-1)).toBe("");
  expect(formatBytes(Number.NaN)).toBe("");
});
