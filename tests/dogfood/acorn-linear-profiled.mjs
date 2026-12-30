// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// Train only on the two pinned external programs. Neither profile collector sees the parser's own input.
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { acornProgram } from "../../scripts/lib/acorn-benchmark.mjs";
import { collectPropertyReadProfile, hotOwnDataSites } from "../../src/backend/wasmgc/program/property-read-profile.ts";
import { buildNativeBenchmark, NATIVE_COMPILE, runNativeBenchmark } from "../../src/benchmarks/native-program.ts";
import { compilePreparedBenchmark, LINEAR_COMPILE } from "../../src/benchmarks/prepared-compile.ts";
import { textDriver, textFunctions, textModule } from "../../src/benchmarks/text-input.ts";
import { TEXT_MEMORY_EXPORT } from "../../src/shared/contracts/text-copy-abi.ts";
import { applyWasmBranchProfile, withoutBranchHints } from "../../src/emit/branch-hints.ts";
import { WasmEncoder } from "../../src/emit/encoder.ts";
import { writeFunctionNames } from "../../src/emit/name-section.ts";
import { Reader } from "../../src/wasm/code-immediates.ts";
import { loadRuntimeInput } from "./acorn-runtime-input.mjs";
import { setupAcorn } from "./setup-acorn.mjs";
import { externalAcornSamples, recordBranchProfile } from "./wasmgc-cold-if.ts";

const [output, target] = process.argv.slice(2);
assert(output && ["linear-trained", "native-trained"].includes(target));
mkdirSync(output);
const native = target === "native-trained";
const { entryModulePath, version } = setupAcorn();
assert.equal(version, "8.16.0");
const program = acornProgram(
  readFileSync(entryModulePath, "utf8"),
  native ? { driver: textDriver, files: textModule } : undefined,
);
const samples = externalAcornSamples();
const workloads = samples.map(({ source, bodyCount }) => (exports) => {
  if (native) {
    const [begin, reserve, end] = textFunctions.map((name) => exports[name]);
    begin();
    const offset = reserve(source.length);
    assert(Number.isSafeInteger(offset) && offset >= 0);
    const units = new Uint16Array(exports[TEXT_MEMORY_EXPORT].buffer, offset, source.length);
    for (let i = 0; i < source.length; i++) units[i] = source.charCodeAt(i);
    end(0);
  } else loadRuntimeInput(exports, source);
  assert.equal(exports.parseSource(), bodyCount);
});

async function emit(options) {
  const result = await compilePreparedBenchmark(program, { ...(native ? NATIVE_COMPILE : LINEAR_COMPILE), ...options });
  assert(result.ok, result.error);
  assert.equal(result.compilerPath, "prepared-ir");
  if (options.optimizeLevel) assert(result.optimized, result.optimizeWarning);
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(result.binary)), []);
  return result.binary;
}

// Use unique function indices only within this exact binary. Remove the temporary names before measuring.
function trainBranches(binary) {
  const plain = withoutBranchHints(binary);
  const reader = new Reader(plain);
  reader.pos = 8;
  let count = 0;
  while (reader.pos < plain.length) {
    const id = reader.byte();
    const payload = reader.blob();
    if (id === 10) count = new Reader(payload).u32();
  }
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

const probes = await emit({ propertyReadProfiling: { mode: "instrument" } });
const instance = new WebAssembly.Instance(new WebAssembly.Module(probes));
for (const run of workloads) run(instance.exports);
const profile = collectPropertyReadProfile(instance);
assert(hotOwnDataSites(profile, profile.moduleSha256).size > 0, "no hot own-data reads during training");
writeFileSync(join(output, "reads.json"), JSON.stringify(profile));
const binary = trainBranches(
  await emit({
    optimizeLevel: 3,
    propertyReadProfiling: { mode: "use", profile },
  }),
);
const ready = new WebAssembly.Instance(new WebAssembly.Module(binary));
for (const run of workloads) run(ready.exports);
writeFileSync(join(output, "trained.wasm"), binary);
if (native) {
  buildNativeBenchmark(binary, join(output, "parser"), {
    entry: "parseSource",
    takesText: "utf16",
    stableResult: true,
    train: (exe, folder) =>
      samples.map(({ source, bodyCount }, i) => {
        const textFile = join(folder, i + ".utf16");
        const profileFile = join(folder, i + ".profraw");
        writeFileSync(textFile, source, "utf16le");
        const run = runNativeBenchmark(exe, { textFile, profileFile, warmup: 1 });
        assert.equal(Number(run.result), bodyCount);
        return profileFile;
      }),
  });
}
