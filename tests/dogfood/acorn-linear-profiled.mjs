// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Independent Linear or Native experiment. The website uses acorn-shared-benchmark.mjs.
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acornProgram } from "../../scripts/lib/acorn-benchmark.mjs";
import { NATIVE_COMPILE } from "../../src/benchmarks/native-program.ts";
import { compilePreparedBenchmark, LINEAR_COMPILE } from "../../src/benchmarks/prepared-compile.ts";
import { textDriver, textModule } from "../../src/benchmarks/text-input.ts";
import { buildParser, pinnedSource, raw, sampleRuns, trainBranches, trainReads } from "./acorn-benchmark-training.mjs";
import { loadUtf16 } from "./acorn-runtime-input.mjs";
import { externalAcornSamples } from "./wasmgc-cold-if.ts";

const [output, target] = process.argv.slice(2);
assert(output && ["linear-trained", "native-trained"].includes(target));
mkdirSync(output);
const native = target === "native-trained";
const program = acornProgram(pinnedSource(), native ? { driver: textDriver, files: textModule } : undefined);
const samples = externalAcornSamples();
const workloads = sampleRuns(samples, native ? loadUtf16 : undefined);

async function emit(options) {
  const result = await compilePreparedBenchmark(program, { ...(native ? NATIVE_COMPILE : LINEAR_COMPILE), ...options });
  const binary = raw(result);
  if (options.optimizeLevel) assert(result.optimized, result.optimizeWarning);
  return binary;
}

const probes = await emit({ propertyReadProfiling: { mode: "instrument" } });
const { profile } = trainReads(probes, workloads);
writeFileSync(join(output, "reads.json"), JSON.stringify(profile));
const binary = trainBranches(
  await emit({ optimizeLevel: 3, propertyReadProfiling: { mode: "use", profile } }),
  workloads,
);
const ready = new WebAssembly.Instance(new WebAssembly.Module(binary));
for (const run of workloads) run(ready.exports);
writeFileSync(join(output, "trained.wasm"), binary);
if (native) buildParser(binary, join(output, "parser"), samples);
