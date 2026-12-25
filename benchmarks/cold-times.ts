// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9435) The cold times of the suite's rows: see benchmarks/cold/measure.mjs for what cold means. */
import type { PreparedBenchmarkBuild, PreparedBenchmarkProgram } from "../src/benchmarks/prepared-compile.js";
import { measureCold } from "./cold/measure.mjs";
import type { BenchmarkResult } from "./harness.js";

/**
 * Add `coldMs` to the measured rows of one benchmark. `measured` pairs each Wasm row with its build; the `js` row gets
 * the time of the same program as JavaScript. A benchmark whose cold runs fail keeps its warm figures.
 */
export async function addColdTimes(
  program: PreparedBenchmarkProgram,
  usesPage: boolean | undefined,
  js: BenchmarkResult | undefined,
  measured: readonly { row: BenchmarkResult; build: PreparedBenchmarkBuild }[],
): Promise<void> {
  const lanes = measured.flatMap(({ row, build }) => (build.ok ? [{ row, binary: build.binary }] : []));
  if (!js || lanes.length === 0) return;
  try {
    const cold = await measureCold(
      program,
      lanes.map(({ binary }) => binary),
      { entry: "run", usesPage },
    );
    js.coldMs = cold.jsUs / 1000;
    for (const [index, { row }] of lanes.entries()) row.coldMs = cold.wasmUs[index]! / 1000;
  } catch (error) {
    process.stderr.write(`\n    [${js.name}: no cold time: ${error instanceof Error ? error.message : error}]\n`);
  }
}
