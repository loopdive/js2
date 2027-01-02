// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// node --import tsx tests/dogfood/acorn-shared-benchmark.mjs <new directory> plain|trained
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acornProgram } from "../../scripts/lib/acorn-benchmark.mjs";
import { compileSharedBenchmark, LINEAR_COMPILE } from "../../src/benchmarks/prepared-compile.ts";
import { textInputDriver, textModule } from "../../src/benchmarks/text-input.ts";
import {
  bridge,
  buildParser,
  gcBranches,
  optimize,
  pinnedSource,
  raw,
  sampleRuns,
  sha,
  trainBranches,
  trainCalls,
  trainReads,
} from "./acorn-benchmark-training.mjs";
import { loadUtf16, runtimeInputDriver } from "./acorn-runtime-input.mjs";
import { externalAcornSamples } from "./wasmgc-cold-if.ts";

const [output, mode] = process.argv.slice(2);
assert(output && ["plain", "trained"].includes(mode));
mkdirSync(output);
const source = pinnedSource();
const program = acornProgram(source, { driver: textInputDriver(runtimeInputDriver), files: textModule });
const manifest = { mode, sourceSha256: sha(source), programSha256: sha(JSON.stringify(program)), bridge };
const save = (name, value) => writeFileSync(join(output, name), JSON.stringify(value, null, 2));
function persistProfile(name, profile) {
  save(name, profile);
  const saved = JSON.parse(readFileSync(join(output, name), "utf8"));
  assert.deepEqual(saved, profile, "profile changed during serialization");
  return saved;
}

// Only the pinned external inputs reach the collectors. Both hosts of a Wasm
// module share its bytes. Each host checks its own input path outside this build.
async function train() {
  const samples = externalAcornSamples();
  const workloads = sampleRuns(samples);
  const linearWorkloads = sampleRuns(samples, loadUtf16);
  const { settings, coverage } = await trainCalls(program, workloads);
  const probes = await compileSharedBenchmark(program, {
    ...settings,
    linearPropertyReadProfiling: { mode: "instrument" },
  });
  const { profile, hotReads } = trainReads(raw(probes.linear), linearWorkloads);
  manifest.training = {
    ...coverage,
    hotReads,
    callbackTargets: ["wasmgc", "linear"],
    guardedMethodInlining: "wasmgc",
    truthiness: ["wasmgc", "linear"],
    propertyReads: "linear",
    inputs: samples.map(({ file, source }) => ({ file, sha256: sha(source) })),
  };
  return {
    settings: persistProfile("profiles.json", { ...settings, linearPropertyReadProfiling: { mode: "use", profile } }),
    samples,
    workloads,
    linearWorkloads,
    standalone: probes.standalone,
  };
}

// The Linear probes leave WasmGC unchanged. Use that companion module as
// the independent control for the saved profiles without another preparation.
async function gcBinary(binary, training) {
  if (!training) return optimize(binary);
  const control = raw(training.standalone);
  assert(Buffer.from(control).equals(binary), "Saved call and truthiness profiles changed the WasmGC module");
  const wasmBranchProfile = await gcBranches(control, training.workloads);
  const trained = await optimize(control, { wasmBranchProfile });
  const replay = await optimize(binary, { wasmBranchProfile: persistProfile("branches.json", wasmBranchProfile) });
  assert(Buffer.from(trained).equals(replay), "Saved branch profile did not reproduce the optimized WasmGC module");
  return replay;
}

function failure(error) {
  console.error(error);
  return { error: String(error) };
}

async function build(name, emitter) {
  try {
    const binary = await emitter();
    writeFileSync(join(output, name + ".wasm"), binary);
    manifest[name] = { bytes: binary.length, sha256: sha(binary) };
    return binary;
  } catch (error) {
    manifest[name] = failure(error);
  }
}

const training = mode === "trained" ? await train() : undefined;
const result = await compileSharedBenchmark(program, training?.settings ?? {});
manifest.sharedCompileMs = result.sharedCompileMs;
manifest.omittedSteps = result.omittedSteps;
await build("standalone", () => gcBinary(raw(result.standalone), training));
const linear = await build("linear", async () => {
  const optimized = await optimize(raw(result.linear), LINEAR_COMPILE);
  return training ? trainBranches(optimized, training.linearWorkloads) : optimized;
});
if (linear) {
  try {
    const parser = join(output, "parser");
    buildParser(linear, parser, training?.samples);
    assert.equal(sha(linear), manifest.linear.sha256);
    const executable = readFileSync(parser);
    manifest.native = { ...manifest.linear, bytes: executable.length, executableSha256: sha(executable) };
  } catch (error) {
    manifest.native = failure(error);
  }
} else manifest.native = { error: manifest.linear.error };
save("builds.json", manifest);
console.log(JSON.stringify(manifest));
