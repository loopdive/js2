// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9235 — Acorn cold and warm, the first benchmark on the homepage. */
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  ACORN_BENCHMARK_FILE,
  JAVASCRIPT_LANE,
  laneRows,
  SCENARIOS,
  validateAcornBenchmark,
  WASM_LANES,
} from "../scripts/lib/acorn-benchmark.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const javascript = { start: 8, first: 59, warm: 7 };
const document = (lane: object) => ({
  benchmarks: [
    ...laneRows(JAVASCRIPT_LANE, { times: javascript }, javascript),
    ...WASM_LANES.flatMap(({ name }) => laneRows(name, lane, javascript)),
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
    validateAcornBenchmark(JSON.parse(readFileSync(resolve(ROOT, ACORN_BENCHMARK_FILE), "utf8")));
    expect(readFileSync(resolve(ROOT, "scripts/build-pages.js"), "utf8")).toContain('"acorn-benchmark.json"');
  });

  it("is the first example on the homepage, with one chart per scenario", () => {
    const html = readFileSync(resolve(ROOT, "website/index.html"), "utf8");
    const groups = [...html.matchAll(/<div class="host-bench-group" id="([^"]+)"/g)].map(([, id]) => id);
    expect(groups[0]).toBe("acorn-bench-group");
    const group = html.slice(html.indexOf('id="acorn-bench-group"'), html.indexOf('id="wasmtime-bench-group"'));
    expect([...group.matchAll(/src-filter="([^"]+)"/g)].map(([, scenario]) => scenario)).toEqual(SCENARIOS);
    expect(existsSync(resolve(ROOT, "scripts/generate-acorn-benchmark.mjs"))).toBe(true);
  });
});
