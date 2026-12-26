// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/**
 * #3904 — the four `dom/*` benchmarks published a JS-only bar.
 *
 * Two independent defects, both covered here:
 *
 * 1. `benchmarks/suites/dom.ts` handed `buildImports` the extern *classes*
 *    (`Document`, `Element`) but never `document` itself. The compiled module
 *    imports `env.global_document`, a `declared_global` intent keyed by the
 *    global's own name, so the lookup missed, fell through to the (absent)
 *    ambient `globalThis.document`, and the module got `undefined` as its
 *    Document handle. Every host-call lane then trapped on its first call with
 *    `Cannot read properties of undefined (reading 'createElement')`.
 *
 * 2. `benchmarks/harness.ts` turned any strategy failure into `return null`,
 *    so the trap never reached `latest.json` — the bar simply vanished from
 *    the chart, indistinguishable from a lane the benchmark deliberately
 *    skips. A failed strategy is now recorded as a `status: "failed"` row.
 */

import { afterEach, describe, expect, it } from "vitest";

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { type BenchmarkDef, type BenchmarkResult, isMeasured, runBenchmark } from "../benchmarks/harness.js";
import { buildHistory, generateMarkdown } from "../benchmarks/report.js";
import { domBenchmarks } from "../benchmarks/suites/dom.js";
import { validateInternalSuite } from "../scripts/benchmark-lifecycle.mjs";

// A compile keeps the worker busy for seconds; its reports need a turn.
afterEach(() => new Promise((resolve) => setImmediate(resolve)));

// (#9449) The DOM lane that this issue repaired ended with the JS host and came back with the page of the IR path.
describe("#3904 x #9449 — dom/* benchmarks run on their page", () => {
  it("gives each of them the page and leaves no lane out", () => {
    expect(domBenchmarks).toHaveLength(4);
    for (const { usesPage, skip } of domBenchmarks) expect([usesPage, skip]).toEqual([true, undefined]);
  });

  it("measures every lane", async () => {
    const def = domBenchmarks.find(({ name }) => name === "dom/read-attributes")!;
    const results = await runBenchmark({ ...def, iterations: 2, warmup: 1 });
    expect(results.map(({ strategy }) => strategy)).toEqual(["js", "gc-native", "linear-memory"]);
    expect(results.filter((row) => !isMeasured(row))).toEqual([]);
  }, 60_000);
});

describe("#3904 — a failed strategy is recorded, not silently dropped", () => {
  /** A def the Prepared path refuses: it uses `document` and names no page. */
  const broken: BenchmarkDef = {
    name: "probe/broken",
    iterations: 2,
    warmup: 1,
    source: `
declare class Document {
  createElement(tag: string): Element;
}
declare class Element {
  appendChild(child: Element): void;
}
declare const document: Document;

export function run(): number {
  const parent = document.createElement("div");
  parent.appendChild(document.createElement("span"));
  return 0;
}`,
    js: () => {},
    skip: ["linear-memory"],
  };

  it("emits a status/error row for the failed lane and no row for a skipped one", async () => {
    const results = await runBenchmark(broken, ["js", "gc-native", "linear-memory"]);

    // Skipped lane: absent entirely — "not applicable".
    expect(results.map((r) => r.strategy)).toEqual(["js", "gc-native"]);

    const failed = results.find((r) => r.strategy === "gc-native")!;
    expect(failed.status).toBe("failed");
    expect(failed.failedPhase).toBe("setup");
    // (#8054) The row carries the Prepared path's refusal, not a generic "compile failed".
    expect(failed.error).toMatch(/^abort-body: 1 abort body\(ies\): run: /);
    expect(failed.compilerPath).toBe("prepared-ir");
    expect(isMeasured(failed)).toBe(false);
    // Placeholder timings must be zero so no consumer mistakes them for data.
    expect(failed.medianMs).toBe(0);

    const js = results.find((r) => r.strategy === "js")!;
    expect(isMeasured(js)).toBe(true);
  }, 60_000);

  it("never lets a zero-median failed lane win the markdown summary", () => {
    const rows: BenchmarkResult[] = [
      {
        name: "b",
        strategy: "js",
        iterations: 1,
        batchSize: 1,
        totalMs: 5,
        avgMs: 5,
        medianMs: 5,
        p95Ms: 5,
      },
      {
        name: "b",
        strategy: "gc-native",
        iterations: 0,
        batchSize: 0,
        totalMs: 0,
        avgMs: 0,
        medianMs: 0,
        p95Ms: 0,
        status: "failed",
        error: "boom",
        failedPhase: "setup",
      },
    ];
    const md = generateMarkdown(rows);
    expect(md).toContain("| b | 5.00ms | FAILED | — | js |");
    expect(md).toContain("## Failed strategies");
    expect(md).toContain("| b | gc-native | setup | boom |");
    // The failed lane must not produce a speedup number.
    expect(md).not.toContain("x faster");
  });

  it("keeps failed lanes out of the history trend series", () => {
    const dir = mkdtempSync(resolve(tmpdir(), "issue-3904-history-"));
    try {
      writeFileSync(
        resolve(dir, "2026-07-31T12-00-00-000Z.json"),
        JSON.stringify([
          { name: "b", strategy: "js", medianMs: 5 },
          {
            name: "b",
            strategy: "gc-native",
            medianMs: 0,
            status: "failed",
            error: "boom",
          },
        ]),
      );
      buildHistory(dir);
      const history = JSON.parse(readFileSync(resolve(dir, "history.json"), "utf8"));
      expect(history).toHaveLength(1);
      expect(history[0].benchmarks.b).toEqual({ js: 5 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("accepts failed rows in the published-artifact validator, but demands a message", () => {
    const ok = [
      { name: "b", strategy: "js", medianMs: 5 },
      {
        name: "b",
        strategy: "gc-native",
        compilerPath: "prepared-ir",
        medianMs: 0,
        status: "failed",
        error: "boom",
      },
    ];
    expect(() => validateInternalSuite(ok)).not.toThrow();

    // A failed row with no explanation is worse than useless.
    expect(() =>
      validateInternalSuite([
        { name: "b", strategy: "js", medianMs: 5 },
        {
          name: "b",
          strategy: "gc-native",
          compilerPath: "prepared-ir",
          medianMs: 0,
          status: "failed",
        },
      ]),
    ).toThrow(/error must be a non-empty message/);

    // The JS reference is the scale for every other lane; it may never fail.
    expect(() =>
      validateInternalSuite([
        {
          name: "b",
          strategy: "js",
          medianMs: 0,
          status: "failed",
          error: "boom",
        },
      ]),
    ).toThrow(/JS baseline must always measure/);

    // A non-failed row still has to carry a positive median.
    expect(() => validateInternalSuite([{ name: "b", strategy: "js", medianMs: 0 }])).toThrow(/medianMs/);
  });
});
