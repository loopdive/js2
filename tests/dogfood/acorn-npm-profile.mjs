// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// Build the npm control and one module after each profile stage. Run timings
// separately, without tsx, with acorn-prepared-paired.mjs --npm.
// node --import tsx tests/dogfood/acorn-npm-profile.mjs .tmp/acorn-stages
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acornDriverProgram } from "../../scripts/lib/npm-compat-driver-program.mjs";
import { optimizeStandaloneLaneBinary } from "../../scripts/lib/npm-compat-opt-budget.mjs";
import { compilePreparedBenchmark } from "../../src/benchmarks/prepared-compile.ts";
import { readSections } from "../../src/emit/wasm-sections.ts";
import { optimizeBinaryAsync } from "../../src/optimize.ts";
import { acornHash, loadNpmInput, npmParse } from "./acorn-prepared-paired.mjs";
import { NPM_COMPAT_PERF_BENCHMARK_EXPORT as entry } from "./npm-compat-perf-specs.mjs";
import { setupAcorn } from "./setup-acorn.mjs";
import { externalAcornWorkloads, recordBranchProfile } from "./wasmgc-cold-if.ts";
import { recordTruthinessProfile } from "./wasmgc-truthiness.ts";

const [output, ...extra] = process.argv.slice(2);
assert(output && !extra.length, "expected a new output directory");
mkdirSync(output);
const write = (name, data) => writeFileSync(join(output, name), data, { flag: "wx" });
const { entryModulePath, version } = setupAcorn();
const bytes = readFileSync(entryModulePath);
assert.equal(createHash("sha256").update(bytes).digest("hex"), acornHash, "expected the pinned Acorn source");
const source = bytes.toString("utf8");
const program = acornDriverProgram(source);
// Reuse both pinned inputs and their expected statement counts. Only the
// invocation differs. The npm driver accepts a batch length.
const workloads = externalAcornWorkloads(undefined, "parseSource").map(
  (run) => (exports) => run({ ...exports, parseSource: () => exports[entry](1) }),
);
const stages = {};

async function compile(truthinessProfiling) {
  const result = await compilePreparedBenchmark(program, {
    target: "standalone",
    unsupportedCode: "throw",
    truthinessProfiling,
  });
  assert(result.ok, result.error);
  assert.equal(result.compilerPath, "prepared-ir");
  return result.binary;
}

// Let the real npm policy supply the static hints for both controls.
// Training requires names. Applying a branch profile also keeps them in the output.
async function optimize(raw, preserveNames, wasmBranchProfile) {
  const options = { requestedLevel: 4, preserveNames };
  if (preserveNames || wasmBranchProfile) {
    options.optimize = (bytes, plan) => optimizeBinaryAsync(bytes, { ...plan, wasmBranchProfile });
  }
  const { binary, metadata } = await optimizeStandaloneLaneBinary(raw, options);
  assert.equal(metadata.optimizationLevel, 4, JSON.stringify(metadata));
  assert(metadata.optimizationVerified);
  return { binary, metadata };
}

async function emit(name, raw, profile) {
  const { binary, metadata } = await optimize(raw, false, profile);
  const module = new WebAssembly.Module(binary);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const { exports } = new WebAssembly.Instance(module);
  const parse = npmParse(exports, module);
  loadNpmInput(exports, source, parse);
  assert.equal(parse(), 422);
  const codeBytes = readSections(binary, name).find((part) => part.id === 10).content.length;
  const sha256 = createHash("sha256").update(binary).digest("hex");
  stages[name] = { sha256, bytes: binary.length, codeBytes, metadata };
  write(name + ".wasm", binary);
  console.log(name, binary.length, "bytes,", codeBytes, "code");
}

async function train(raw, truth) {
  const { binary } = await optimize(raw, true);
  // Recollect downstream decisions on the transformed module at each step.
  for (const [name, outline, inline, typed] of [
    ["edges", false, false, false],
    ["outlined", true, false, false],
    ["hot", true, true, false],
    ["typed", true, true, true],
  ]) {
    if (!truth && !typed) continue;
    const profile = recordBranchProfile(binary, workloads, "start", outline, inline, typed);
    if (outline)
      assert(
        profile.functions.some((f) => f.coldArms?.some(Boolean)),
        "missing cold arms",
      );
    if (inline) assert(profile.hotCalls?.length, "missing hot calls");
    if (typed) assert(profile.typedBranches?.length, "missing typed branches");
    await emit(truth ? name : "wasm-only", raw, profile);
  }
}

const baseline = await compile();
await emit("static", baseline);
await train(baseline, false);
const map = await compile({ mode: "map" });
const profile = recordTruthinessProfile(map, workloads, "start");
const truth = await compile({ mode: "use", profile });
await emit("truth", truth);
await train(truth, true);
const manifest = {
  version,
  node: process.version,
  v8: process.versions.v8,
  truthinessSites: profile.sites.length,
  stages,
};
write("manifest.json", JSON.stringify(manifest, null, 2) + "\n");
