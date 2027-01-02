// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10056) Octane worker: the module that the lane `ir-linear` compiled, as a native program. The program times
// `octane_run(reps)` itself, one validated call and then the same samples as every lane.
//
//   node --import tsx benchmarks/octane/worker-native.mjs --bench richards --lane native --wasm <file> --reps N
import { readFileSync, statSync } from "node:fs";

import { buildNativeBenchmark, runNativeBenchmark } from "../../src/benchmarks/native-program.ts";
import {
  describeThrown,
  emitReady,
  emitRow,
  llvmFinishes,
  octaneScore,
  parseWorkerArgs,
  runFigures,
} from "./common.mjs";
import { MANIFEST } from "./fetch.mjs";

/** Below the limit of run.mjs, which would end this worker and leave the program running. */
const RUN_TIMEOUT_MS = 570_000;
const { bench, lane, reps, samples, wasm } = parseWorkerArgs();
const row = { bench, lane, engine: "native program" };
const program = wasm.replace(/\.wasm$/, "");

const started = performance.now();
try {
  const module = readFileSync(wasm);
  if (llvmFinishes(module)) row.optimizer = "llvm";
  buildNativeBenchmark(module, program, {
    optimize: row.optimizer !== undefined,
    entry: "octane_run",
    takesNumber: true,
    last: "octane_teardown",
  });
} catch (error) {
  emitRow({ ...row, status: "compile-error", error: describeThrown(error) });
}
Object.assign(row, {
  program,
  compileMs: Math.round(performance.now() - started),
  binaryBytes: statSync(program).size,
});
emitReady(row);

try {
  const { result, samplesUs } = runNativeBenchmark(program, { argument: reps, samples, timeoutMs: RUN_TIMEOUT_MS });
  const figures = runFigures(
    reps,
    Number(result),
    samplesUs.map((us) => us / 1000),
  );
  emitRow({
    ...row,
    status: MANIFEST.benchmarks[bench].hasValidation ? "pass" : "pass-unvalidated",
    ...figures,
    octaneScore: octaneScore(bench, figures.meanUsPerRun),
  });
} catch (error) {
  emitRow({ ...row, status: "runtime-error", phase: "run", reps, error: describeThrown(error) });
}
