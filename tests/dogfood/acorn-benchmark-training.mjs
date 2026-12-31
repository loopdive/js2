// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Shared by the website build and the independent profile experiments.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { collectPropertyReadProfile, hotOwnDataSites } from "../../src/backend/wasmgc/program/property-read-profile.ts";
import { buildNativeBenchmark, runNativeBenchmark } from "../../src/benchmarks/native-program.ts";
import { compilePreparedBenchmark, optimizeBenchmark } from "../../src/benchmarks/prepared-compile.ts";
import { textFunctions } from "../../src/benchmarks/text-input.ts";
import { applyWasmBranchProfile, withoutBranchHints } from "../../src/emit/branch-hints.ts";
import { WasmEncoder } from "../../src/emit/encoder.ts";
import { writeFunctionNames } from "../../src/emit/name-section.ts";
import { SECTION } from "../../src/emit/opcodes.ts";
import { readSections, readU32 } from "../../src/emit/wasm-sections.ts";
import { TEXT_MEMORY_EXPORT } from "../../src/shared/contracts/text-copy-abi.ts";
import { loadRuntimeInput } from "./acorn-runtime-input.mjs";
import { setupAcorn } from "./setup-acorn.mjs";
import { callCoverage, countsCalls, recordGuardedCalls } from "./wasmgc-call-targets.ts";
import { recordBranchProfile } from "./wasmgc-cold-if.ts";
import { recordTruthinessProfile } from "./wasmgc-truthiness.ts";

export const bridge = [TEXT_MEMORY_EXPORT, ...textFunctions];
export const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");

export function pinnedSource() {
  const source = readFileSync(setupAcorn().entryModulePath, "utf8");
  assert.equal(sha(source), "efb0124a960b34d53f9928c4926bfcfd300bb6a3d7ab64ee949b3a8bed1c7e5f");
  return source;
}

export function sampleRuns(samples, load = loadRuntimeInput) {
  return samples.map(({ source, bodyCount }) => (exports) => {
    load(exports, source, bridge);
    assert.equal(exports.parseSource(), bodyCount);
  });
}

export function raw(build) {
  assert(build.ok, build.error);
  assert.equal(build.compilerPath, "prepared-ir");
  assert(!build.optimizeWarning, build.optimizeWarning);
  return build.binary;
}

const NO_CALLS = { schema: "prepared-call-targets-v1", sites: [] };

// Both collectors use one raw module and separate instances. Where the types are known, no call is left to count.
export async function trainCalls(program, workloads) {
  const probes = raw(
    await compilePreparedBenchmark(program, {
      target: "standalone",
      callTargetProfiling: {
        ...NO_CALLS,
        instrumentGuardedCalls: true,
        instrumentCallbackCalls: true,
      },
      truthinessProfiling: { mode: "map" },
    }),
  );
  const callTargetProfiling = countsCalls(probes) ? recordGuardedCalls(probes, workloads, undefined, true) : NO_CALLS;
  const profile = recordTruthinessProfile(probes, workloads, "start");
  return {
    settings: { callTargetProfiling, truthinessProfiling: { mode: "use", profile } },
    coverage: { ...callCoverage(callTargetProfiling), conditions: profile.sites.length },
  };
}

export function trainReads(binary, workloads) {
  const reader = new WebAssembly.Instance(new WebAssembly.Module(binary));
  for (const run of workloads) run(reader.exports);
  const profile = collectPropertyReadProfile(reader);
  return { profile, hotReads: hotOwnDataSites(profile, profile.moduleSha256).size };
}

export async function optimize(binary, options = {}) {
  const result = await optimizeBenchmark(binary, { target: "standalone", ...options, optimizeLevel: 3 });
  assert(result.optimized && !result.warning, result.warning || "unoptimized module");
  // Check the final imports independently of which Wasm features this Node supports.
  for (const { id, content } of readSections(result.binary, "Acorn")) {
    if (id === SECTION.import) assert.equal(readU32(content, 0, "import count").value, 0);
  }
  return result.binary;
}

export async function gcBranches(binary, workloads) {
  const named = await optimize(binary, { preserveNames: true });
  const profile = recordBranchProfile(named, workloads, "start", true, true, true);
  assert(profile.functions.length);
  return profile;
}

// Use unique function indices only within this exact binary. Remove the temporary names before measuring.
export function trainBranches(binary, workloads) {
  const plain = withoutBranchHints(binary);
  const code = readSections(plain, "Acorn").find(({ id }) => id === SECTION.code);
  const count = code && readU32(code.content, 0, "function count").value;
  assert(count > 0);
  const names = new WasmEncoder();
  writeFunctionNames(new Map(Array.from({ length: count }, (_, i) => [i, "f" + i])), names);
  const suffix = names.finish();
  const named = Buffer.concat([plain, suffix]);
  const profile = recordBranchProfile(named, workloads);
  const { binary: hinted, hints } = applyWasmBranchProfile(named, profile);
  assert(hints > 0);
  assert.deepEqual(hinted.slice(-suffix.length), suffix);
  const trained = hinted.slice(0, -suffix.length);
  assert.deepEqual(withoutBranchHints(trained), plain);
  return trained;
}

export function buildParser(binary, executable, samples) {
  const train = (exe, folder) =>
    samples.map(({ source, bodyCount }, i) => {
      const textFile = join(folder, i + ".utf16");
      const profileFile = join(folder, i + ".profraw");
      writeFileSync(textFile, source, "utf16le");
      const run = runNativeBenchmark(exe, { textFile, profileFile, warmup: 1 });
      assert.equal(Number(run.result), bodyCount);
      return profileFile;
    });
  buildNativeBenchmark(binary, executable, {
    entry: "parseSource",
    takesText: "utf16",
    stableResult: true,
    train: samples && train,
  });
}
