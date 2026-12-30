// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { join } from "node:path";
import { runNativeBenchmark } from "../../src/benchmarks/native-program.ts";
import { checksumMismatch } from "./npm-compat-perf.mjs";

// A matrix partial may later become public, even when its worker ran with --no-write.
export function trainingSeed(args, { native, partial }) {
  const name = "--native-train-seed";
  const values = args.flatMap((arg, i) =>
    arg === name ? [args[i + 1]] : arg.startsWith(name + "=") ? [arg.slice(name.length + 1)] : [],
  );
  if (!values.length) return undefined;
  if (!native || partial) throw new Error(name + " requires --lane native-dynamic without --partial-output");
  const [value] = values;
  if (values.length !== 1 || !/^\d+$/.test(value) || Number(value) > 0xffffffff)
    throw new Error(name + " expects one unsigned 32-bit integer");
  return Number(value);
}

export function packageBatch(operation, seed) {
  return (iterations) => {
    let sum = 0;
    for (let i = 0; i < iterations; i++) sum += operation(seed, i);
    return sum;
  };
}

const BATCH = 32;

// Different seeds can select the same strings (for instance after a remainder).
// Outside the clocks, check the exact inputs of the measured batch.
export function checkTrainingInputs(input, training, measured, count) {
  function key(seed, i) {
    const text = input(seed, i);
    if (typeof text !== "string") throw new Error("Training requires reproducible string inputs");
    return text;
  }
  const seen = new Set(Array.from({ length: BATCH }, (_, i) => key(training, i)));
  for (let i = 0; i < count; i++)
    if (seen.has(key(measured, i))) throw new Error("Training shares an input with the measured batch");
}

export function trainPackage(lane, seed, run = runNativeBenchmark) {
  if (
    typeof lane.inputForSeed !== "function" ||
    lane.runtimeArgument === undefined ||
    lane.inputText !== undefined ||
    lane.runtimeArgument === seed
  )
    throw new Error("Training needs a seeded workload and a seed distinct from the measurement");
  // Reject a collision on the first input before paying for LLVM. The full
  // measurement count is known only after calibration of the final program.
  checkTrainingInputs(lane.inputForSeed, seed, lane.runtimeArgument, 1);
  const argument = BATCH;
  const expected = packageBatch(lane.nodeOperation, seed)(argument);
  return (exe, folder) => {
    const profileFile = join(folder, "package.profraw");
    const { result, sampleResult } = run(exe, { seed, argument, samples: 1, profileFile });
    for (const value of [result, sampleResult]) {
      const mismatch = checksumMismatch(Number(value), expected, "Native training");
      if (mismatch) throw new Error(mismatch);
    }
    return [profileFile];
  };
}
