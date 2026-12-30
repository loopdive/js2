// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Standalone WasmGC experiment. The website uses acorn-shared-benchmark.mjs.
// node --import tsx tests/dogfood/acorn-profiled-benchmark.mjs <new output directory>
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acornProgram } from "../../scripts/lib/acorn-benchmark.mjs";
import { compilePreparedBenchmark } from "../../src/benchmarks/prepared-compile.ts";
import { gcBranches, optimize, pinnedSource, raw, sampleRuns, trainCalls } from "./acorn-benchmark-training.mjs";
import { externalAcornSamples } from "./wasmgc-cold-if.ts";

const output = process.argv[2];
assert(output, "Specify a new output directory");
mkdirSync(output);
const program = acornProgram(pinnedSource());
const workloads = sampleRuns(externalAcornSamples());
const emit = async (options) => raw(await compilePreparedBenchmark(program, { target: "standalone", ...options }));

const { settings, coverage } = await trainCalls(program, workloads);
const binary = await emit(settings);
const wasmBranchProfile = await gcBranches(binary, workloads);
const trained = await optimize(binary, { wasmBranchProfile });
const control = await optimize(await emit({}));
const profiles = join(output, "profiles.json");
writeFileSync(profiles, JSON.stringify({ ...settings, wasmBranchProfile }));
const replay = await emit({ ...JSON.parse(readFileSync(profiles, "utf8")), optimizeLevel: 3 });
assert(Buffer.from(trained).equals(replay), "Saved profiles did not reproduce the optimized module");
writeFileSync(join(output, "control.wasm"), control);
writeFileSync(join(output, "trained.wasm"), trained);
console.log({ ...coverage, control: control.length, trained: trained.length });
