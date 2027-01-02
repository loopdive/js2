// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9435) The cold times of the suite's rows: see benchmarks/cold/measure.mjs for what cold means. */
import type { PreparedBenchmarkProgram } from "../src/benchmarks/prepared-compile.js";
import { type ColdBuild, type ColdTime, measureCold } from "./cold/measure.mjs";
import type { BenchmarkResult } from "./harness.js";

/**
 * Add `coldMs` and `coldSteps` to the measured rows of one benchmark. `measured` pairs each compiled row with its build; the `js` row gets
 * the time of the same program as JavaScript. A benchmark whose cold runs fail keeps its warm figures.
 */
export async function addColdTimes(
  program: PreparedBenchmarkProgram,
  usesPage: boolean | undefined,
  js: BenchmarkResult | undefined,
  measured: readonly { row: BenchmarkResult; build: ColdBuild | undefined }[],
): Promise<void> {
  const lanes = measured.flatMap(({ row, build }) => (build ? [{ row, build }] : []));
  if (!js || lanes.length === 0) return;
  try {
    const cold = await measureCold(
      program,
      lanes.map(({ build }) => build),
      { entry: "run", usesPage },
    );
    const add = (row: BenchmarkResult, { us, steps }: ColdTime) =>
      Object.assign(row, { coldMs: us / 1000, coldSteps: steps });
    add(js, cold.js);
    for (const [index, { row }] of lanes.entries()) add(row, cold.builds[index]!);
  } catch (error) {
    process.stderr.write(`\n    [${js.name}: no cold time: ${error instanceof Error ? error.message : error}]\n`);
  }
}
