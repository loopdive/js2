// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Build Acorn for WasmGC with and without training. scripts/generate-acorn-benchmark.mjs publishes the trained one.
// node --import tsx tests/dogfood/acorn-profiled-benchmark.mjs <new output directory>
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acornProgram } from "../../scripts/lib/acorn-benchmark.mjs";
import { compilePreparedBenchmark, optimizeBenchmark } from "../../src/benchmarks/prepared-compile.ts";
import { setupAcorn } from "./setup-acorn.mjs";
import { mixedCallCoverage, recordGuardedCalls } from "./wasmgc-call-targets.ts";
import { externalAcornWorkloads, recordExternalAcornProfile } from "./wasmgc-cold-if.ts";
import { recordTruthinessProfile } from "./wasmgc-truthiness.ts";

const output = process.argv[2];
assert(output, "Specify a new output directory");
const { entryModulePath } = setupAcorn();
const source = readFileSync(entryModulePath);
assert.equal(
  createHash("sha256").update(source).digest("hex"),
  "efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f",
  "Expected the original Acorn 8.16.0 module",
);
const program = acornProgram(source.toString("utf8"));
const workloads = externalAcornWorkloads(undefined, "parseSource");
mkdirSync(output);

async function emit(options) {
  const build = await compilePreparedBenchmark(program, { target: "standalone", ...options });
  assert(build.ok, build.error);
  assert(!build.optimizeWarning, build.optimizeWarning);
  return build.binary;
}

async function optimize(binary, options) {
  const result = await optimizeBenchmark(binary, { target: "standalone", optimizeLevel: 3, ...options });
  assert(result.optimized && !result.warning, result.warning);
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(result.binary)), []);
  return result.binary;
}

// Both collectors use one raw module and separate instances. The workloads
// check the pinned esbuild and Axios inputs and the number of statements.
const probes = await emit({
  callTargetProfiling: {
    schema: "prepared-call-targets-v1",
    sites: [],
    instrumentGuardedCalls: true,
    instrumentCallbackCalls: true,
  },
  truthinessProfiling: { mode: "map" },
});
const callTargetProfiling = recordGuardedCalls(probes, workloads, undefined, true);
const coverage = mixedCallCoverage(callTargetProfiling);
const profile = recordTruthinessProfile(probes, workloads, "start");
const truthinessProfiling = { mode: "use", profile };

// Learn branches after specialization. Optimize the very same raw bytes again
// with that profile, leaving out the training names and counters.
const raw = await emit({ callTargetProfiling, truthinessProfiling });
const named = await optimize(raw, { preserveNames: true });
const wasmBranchProfile = recordExternalAcornProfile(named, "branch", true, true, true);
assert(wasmBranchProfile.functions.length);
const trained = await optimize(raw, { wasmBranchProfile });
const control = await optimize(await emit({}));
const profiles = join(output, "profiles.json");
writeFileSync(profiles, JSON.stringify({ callTargetProfiling, truthinessProfiling, wasmBranchProfile }));
const replay = await emit({ ...JSON.parse(readFileSync(profiles, "utf8")), optimizeLevel: 3 });
assert(Buffer.from(trained).equals(replay), "Saved profiles did not reproduce the optimized module");
writeFileSync(join(output, "control.wasm"), control);
writeFileSync(join(output, "trained.wasm"), trained);
console.log({ ...coverage, conditions: profile.sites.length, control: control.length, trained: trained.length });
