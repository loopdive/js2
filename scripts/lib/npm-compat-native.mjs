// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// (#10405) Time the package's existing dynamic batch as a native executable.
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildNativeBenchmark, runNativeBenchmark } from "../../src/benchmarks/native-program.ts";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT } from "../../tests/dogfood/npm-compat-perf-specs.mjs";
import { compareSamples } from "../../tests/dogfood/popular/evidence.mjs";
import { measureLaneCold } from "./npm-compat-cold.mjs";
import { checksumMismatch, failedPerfLane, measureStandalonePerf } from "./npm-compat-perf.mjs";

export async function measureNativePackage(lane, binary) {
  const { runtimeArgument: seed, inputText, nodeOperation, sampleCount, sampleOp } = lane;
  const fail = (status, message, extra) => failedPerfLane("native", status, message, extra);
  if (lane.oracleFailure) return fail("oracle-unavailable", lane.oracleFailure);
  const dir = mkdtempSync(join(tmpdir(), "js2-npm-native-"));
  const native = join(dir, "benchmark");
  let phase = "build";
  try {
    const textFile = inputText === undefined ? undefined : join(dir, "input.utf16");
    if (textFile) writeFileSync(textFile, inputText, "utf16le");
    buildNativeBenchmark(binary, native, {
      entry: NPM_COMPAT_PERF_BENCHMARK_EXPORT,
      takesNumber: true,
      takesSeed: seed !== undefined,
      takesText: !!textFile,
    });
    phase = "checksum";
    const run = (argument, value = seed) =>
      Number(runNativeBenchmark(native, { argument, seed: value, textFile }).result);
    const nodeBatch = (iterations) => {
      let sum = 0;
      for (let i = 0; i < iterations; i++) sum += nodeOperation(seed, i);
      return sum;
    };
    const expectedChecksum = nodeBatch(1);
    const actualChecksum = run(1);
    const mismatch = checksumMismatch(actualChecksum, expectedChecksum, "Native");
    const checked = { expectedChecksum, actualChecksum, executableBytes: statSync(native).size };
    if (mismatch) return fail("result-mismatch", mismatch, checked);
    if (sampleCount) {
      checked.apiTests = compareSamples(sampleCount, nodeOperation, run, () => run);
      if (checked.apiTests.status === "blocked") return fail("oracle-unavailable", checked.apiTests.reason, checked);
      if (checked.apiTests.passed !== sampleCount)
        return fail("result-mismatch", checked.apiTests.reason ?? "An input differed from Node.js", checked);
    }

    phase = "measure";
    // The executable prepares the package and calls the batch once before its timed sample.
    // The timing excludes process startup. Verify the return of the timed call itself.
    const nativeBatch = (iterations, calibrating = false) => {
      const sample = runNativeBenchmark(native, { argument: iterations, seed, textFile, samples: 1 });
      const us = sample.samplesUs[0] / iterations;
      // The shortest call can fall between clock ticks. Grow the batch before recording any time.
      if (!Number.isFinite(us) || us < 0 || (!calibrating && us === 0))
        throw new Error("Missing native batch duration");
      return { checksum: Number(sample.sampleResult), us };
    };
    const result = measureStandalonePerf(sampleOp, run, nodeBatch, { placement: "native", nativeBatch });
    if (result.status !== "measured") return result;
    const cold = await measureLaneCold(lane, { native, textFile });
    return { ...result, ...checked, ...cold, runtimeArgumentSuppliedAfterCompile: true };
  } catch (error) {
    return fail(phase === "build" ? "compile-error" : "runtime-error", error.message, { phase });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
