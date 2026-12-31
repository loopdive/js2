// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
// One linear module, one partition into LLVM units, two executables.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { hash } from "node:crypto";
import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { compileInOwnProcess } from "../../scripts/lib/npm-compat-codegen.mjs";
import { resolvedProgram } from "../../scripts/lib/resolved-program.mjs";
import { NATIVE_COMPILE } from "../../src/benchmarks/native-program.ts";
import { typedEntryProgram } from "../../src/benchmarks/prepared-compile.ts";
import { buildExecutable, linkFlags, runClang } from "../../src/native/build-executable.ts";
import { madeFor, nativeLevel, selectClang } from "../../src/native/clang.ts";

const entry = "__npmCompatStandaloneBenchmark";
const signature = [{ name: entry, arity: 2 }];
const here = import.meta.dirname;
const digest = (data) => hash("sha256", data);

export async function fullProgram() {
  const program = await resolvedProgram(resolve(here, "../.."), join(here, "entry.mjs"), signature, {
    privateFs: true,
    platform: "node",
  });
  assert(Object.keys(program.files).some((key) => key.endsWith("/typescript/lib/typescript.js")));
  return program;
}

function tinyProgram() {
  const wrapper = readFileSync(join(here, "entry.mjs"), "utf8");
  const program = typedEntryProgram(wrapper, signature);
  program.files["workload.mjs"] = 'export default function run(){return "OK🌐"}';
  return program;
}

function checkWasm(bytes, expected) {
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  for (const n of [1, 2]) {
    const run = new WebAssembly.Instance(module).exports[entry];
    assert.equal(run(n, 1), n * expected.length);
    for (let i = 0; i < expected.length; i++) assert.equal(run(0, i), expected.charCodeAt(i), "Wasm result at " + i);
  }
}

// Match the compiler's program-N, quick-N, shared data, runtime link order.
// A quick unit was already compiled once at -O0. Reuse that exact object.
export function controlInputs(names) {
  function index(name) {
    if (name === "runtime.c") return Infinity;
    if (name === "shared-bytes.ll") return Number.MAX_SAFE_INTEGER;
    const match = /^(?:program|quick)(?:-(\d+))?\.ll$/.exec(name);
    assert(match, "unknown translation unit " + name);
    return Number(match[1] ?? 0);
  }
  assert(names.includes("runtime.c"));
  return names
    .filter((n) => /\.(ll|c)$/.test(n))
    .sort((a, b) => index(a) - index(b))
    .map((n) => (n.startsWith("quick-") ? n + ".o" : n));
}

function nativePair(bytes, dir, tool, length) {
  const control = join(dir, "plain");
  const system = madeFor(tool.compiler);
  const started = performance.now();
  const metrics = { system, tool, maxTrainingBodyBytes: 32 * 1024 * 1024 };
  buildExecutable(
    bytes,
    join(dir, "trained"),
    {
      compiler: tool.compiler,
      maxTrainingBodyBytes: metrics.maxTrainingBodyBytes,
      train(exe, folder) {
        const t = performance.now();
        metrics.instrumentedMs = t - started;
        const profile = join(folder, "training.profraw");
        const row = JSON.parse(
          execFileSync(exe, ["train"], { env: { ...process.env, LLVM_PROFILE_FILE: profile }, timeout: 240000 }),
        );
        assert.equal(row.chars, length);
        assert.equal(row.times.length, 12);
        metrics.trainingMs = performance.now() - t;
        metrics.profile = digest(readFileSync(profile));
        const units = controlInputs(readdirSync(folder));
        metrics.inputs = Object.fromEntries(units.map((n) => [n, digest(readFileSync(join(folder, n)))]));
        const begin = performance.now();
        runClang(tool.compiler, [
          nativeLevel,
          ...units.map((n) => join(folder, n)),
          "-o",
          control,
          ...linkFlags(system),
        ]);
        metrics.controlMs = performance.now() - begin;
        return [profile];
      },
    },
    { text: readFileSync(join(here, "native.c"), "utf8"), entries: { names: [entry] } },
  );
  metrics.pairMs = performance.now() - started;
  metrics.trainedMs = metrics.pairMs - metrics.controlMs;
  return metrics;
}

export async function buildPair(dir, expected, fixture) {
  const tool = selectClang(process.env.CC);
  const options = { ...NATIVE_COMPILE, unsupportedCode: "throw" };
  const start = performance.now();
  const program = fixture ? tinyProgram() : await fullProgram();
  const graphMs = performance.now() - start;
  const built = await compileInOwnProcess(program, options, {
    lane: "typescript-check-emit",
    timeoutMs: 7200000,
    nodeArgs: ["--max-old-space-size=12288", "--stack-size=4000", "--heap-growing-percent=15", "--import", "tsx"],
  });
  assert(built.ok, built.error);
  assert.equal(built.compilerPath, "prepared-ir");
  assert.equal(built.target, "linear");
  assert.equal(built.optimized, false);
  const compilerProcessMs = performance.now() - start - graphMs;
  checkWasm(built.binary, expected);
  writeFileSync(join(dir, "raw.wasm"), built.binary, { flag: "wx" });
  return {
    options,
    graphMs,
    compilerProcessMs,
    graphFiles: Object.keys(program.files).length,
    compileMs: built.compileMs,
    abortSites: built.abortSites.length,
    native: nativePair(built.binary, dir, tool, expected.length),
  };
}
