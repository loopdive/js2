// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9235 — Acorn cold and warm, the first benchmark on the homepage. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACORN_BENCHMARK_FILE,
  JAVASCRIPT_LANE,
  laneRows,
  lanesIn,
  validateAcornBenchmark,
  COMPILED_LANES,
} from "../scripts/lib/acorn-benchmark.mjs";
import { lanesFor, SERIES } from "../website/components/benchmark-speed-data.js";

const ROOT = resolve(import.meta.dirname, "..");
const javascript = { start: 8, first: 59, warm: 7 };
const document = (lane: object) => ({
  benchmarks: [
    ...laneRows(JAVASCRIPT_LANE, { times: javascript }, javascript),
    ...COMPILED_LANES.flatMap(({ name }) => laneRows(name, lane, javascript)),
  ],
});

describe("#9235 Acorn benchmark", () => {
  it("compares every lane with JavaScript in the same scenario", () => {
    const [start] = laneRows("Linear memory, Wasmtime", { times: { start: 1.14, first: 44, warm: 40 } }, javascript);
    expect(start).toMatchObject({ path: "acorn", scenario: "start", wasmUs: 1140, jsUs: 8000, label: "1.1 ms" });
  });

  it("keeps a failed lane as a named row, and refuses a lane that is missing or empty", () => {
    const failed = document({ error: "refused" });
    expect(failed.benchmarks.at(-1)).toMatchObject({ label: "failed", error: "refused" });
    expect(() => validateAcornBenchmark(failed)).not.toThrow();
    expect(() => validateAcornBenchmark({ benchmarks: failed.benchmarks.slice(1) })).toThrow(/each lane/);
    expect(() => validateAcornBenchmark(document({ times: { start: 1, first: 0, warm: 1 } }))).toThrow(/measured/);
  });

  it("publishes a valid file", () => {
    const published = JSON.parse(readFileSync(resolve(ROOT, ACORN_BENCHMARK_FILE), "utf8"));
    // A lane added since is only in the next file that CI writes (#10056).
    const lanes = lanesIn(published);
    expect(lanes.length).toBeGreaterThan(0);
    validateAcornBenchmark(published, lanes);
    expect(readFileSync(resolve(ROOT, "scripts/build-pages.js"), "utf8")).toContain('"acorn-benchmark.json"');
  });

  it("is the first example on the homepage, a row per compiled lane", () => {
    const html = readFileSync(resolve(ROOT, "website/index.html"), "utf8");
    expect(html.match(/<benchmark-speeds series="(\w+)"/)?.[1]).toBe("acorn");
    const rows = SERIES.acorn.rows(document({ times: { start: 1, first: 118, warm: 14 } }));
    expect(rows).toEqual(
      COMPILED_LANES.map(({ name }) =>
        expect.objectContaining({ program: "Acorn", build: name, warm: 0.5, cold: 0.5 }),
      ),
    );
  });

  it("shows the build trained on sample runs beside the normal one, for each selected backend (#10425)", () => {
    const rows = SERIES.acorn.rows(document({ times: { start: 1, first: 118, warm: 14 } }));
    const builds = (target: string) =>
      lanesFor({ target, engine: "v8" }, rows).map(({ build }: { build: string }) => build);
    const pair = (label: string) => [label, label + ", trained on sample runs"];
    expect(builds("wasmgc")).toEqual([...pair("Native"), ...pair("WasmGC, Node.js")]);
    expect(builds("linear")).toEqual([...pair("Native"), ...pair("Linear memory, Node.js")]);
    for (const [target, label] of [
      ["wasmgc", "WasmGC"],
      ["linear", "Linear memory"],
    ]) {
      const shown = lanesFor({ target, engine: "wasmtime" }, rows);
      expect(shown.map(({ build }: { build: string }) => build)).toEqual([
        ...pair("Native"),
        ...pair(label + ", Wasmtime"),
      ]);
    }
  });
});
