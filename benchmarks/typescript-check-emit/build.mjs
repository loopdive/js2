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

import { checkpointInputs, readCheckpoint, saveCheckpoint, workerInput } from "./checkpoint.mjs";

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
  // Give the fixture real eligible reads without adding synthetic accesses to TypeScript.
  const fields = Array.from({ length: 24 }, (_, i) => "this.f" + i + "=" + i + ";").join("");
  program.files["workload.mjs"] = `function Row(n){this.x=n; this.y=n+2; ${fields}}
    function total(seed, change) {
      const a = new Row(seed), b = new Row(seed+1);
      const rows = [a, b];
      a.x = 1; b.x = 2;
      if (change) Object.defineProperty(a, 'x', {get() { return 2; }});
      let t = 0;
      for (let i = 0; i < 8; i++) { const o = rows[i % 2]; t += o.x + o.y; }
      return t;
    }
    export default function run() { return total(1, false) === 40 && total(1, true) === 44 ? "OK🌐" : "error"; }`;
  return program;
}

function checkResult(run, expected) {
  for (let i = 0; i < expected.length; i++) assert.equal(run(0, i), expected.charCodeAt(i), "Wasm result at " + i);
}

export async function checkWasm(bytes, expected, training = false, verification) {
  // A control build can use a compiler revision predating field training.
  const collect =
    training && (await import("../../src/backend/wasmgc/program/wide-field-profile.ts")).collectWideFieldProfile;
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  const instrumented = WebAssembly.Module.exports(module).some((e) => e.name.startsWith("__js2_pgo_wide_"));
  assert.equal(instrumented, training, "unexpected field instrumentation");
  for (const n of [1, 2]) {
    const instance = new WebAssembly.Instance(module);
    const run = instance.exports[entry];
    assert.equal(run(n, 1), n * expected.length);
    // Take the snapshot before inspecting the answer, then require that entire answer.
    const profile = collect && collect(instance);
    checkResult(run, expected);
    if (n === 1) {
      assert(verification, "missing TypeScript verification answer");
      assert.equal(run(1, -1), verification.length);
      checkResult(run, verification);
    }
    if (profile) {
      assert(profile.wideFields.length, "no successful own field reads");
      return profile;
    }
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

// The immutable callback supplies link order directly. Keep only the hashes, even for large units.
export function nativeInputs(bounded) {
  const hashes = new Map();
  function record(name, data) {
    assert(!hashes.has(name), "duplicate LLVM input " + name);
    hashes.set(name, digest(data));
  }
  return {
    onImmutableInput: bounded ? record : undefined,
    finish(folder) {
      const files = readdirSync(folder);
      if (bounded) {
        assert(hashes.size > 1, "missing LLVM inputs from compiler");
        assert(!files.some((name) => name.endsWith(".ll")), "temporary LLVM sources still present");
        const sources = files
          .filter((name) => name.endsWith(".ll.o") || name === "runtime.c.o")
          .map((name) => name.slice(0, -2));
        assert.deepEqual([...hashes.keys()], controlInputs(sources), "LLVM inputs differ from compiled link order");
      } else {
        for (const name of controlInputs(files)) record(name, readFileSync(join(folder, name)));
      }
      return Object.fromEntries(hashes);
    },
  };
}

// The original synchronous driver remains available when comparing older compilers.
export function requestedJobs(value, directory, bounded) {
  if (bounded !== undefined)
    assert(bounded === "1" && value !== undefined, "JS2_LLVM_BOUNDED_INPUTS requires 1 and JS2_LLVM_JOBS");
  if (directory !== undefined)
    assert(value !== undefined && directory.trim(), "JS2_LLVM_OBJECTS needs a directory and JS2_LLVM_JOBS");
  if (value === undefined) return;
  assert(/^[1-9][0-9]*$/.test(value) && Number.isSafeInteger(Number(value)), "expected a positive JS2_LLVM_JOBS count");
  return Number(value);
}

function countedStore(store, metrics, stage) {
  const counts = { lookups: 0, compiled: 0 };
  metrics[stage] = counts;
  return {
    read(key) {
      counts.lookups++;
      return store.read(key);
    },
    write(key, bytes) {
      counts.compiled++;
      store.write(key, bytes);
    },
  };
}

async function nativePair(bytes, dir, tool, length, parallel) {
  const control = join(dir, "plain");
  const system = madeFor(tool.compiler);
  const started = performance.now();
  const metrics = { system, tool, maxTrainingBodyBytes: 32 * 1024 * 1024 };
  const main = { text: readFileSync(join(here, "native.c"), "utf8"), entries: { names: [entry] } };
  const output = join(dir, "trained");
  const { onImmutableInput, finish } = nativeInputs(parallel?.bounded);
  const options = { compiler: tool.compiler, maxTrainingBodyBytes: metrics.maxTrainingBodyBytes, train };

  function train(exe, folder) {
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
    metrics.inputs = finish(folder);
    if (!parallel) {
      const units = Object.keys(metrics.inputs);
      const begin = performance.now();
      runClang(tool.compiler, [nativeLevel, ...units.map((n) => join(folder, n)), "-o", control, ...linkFlags(system)]);
      metrics.controlMs = performance.now() - begin;
    }
    return [profile];
  }

  if (parallel) {
    const { jobs, build, directory } = parallel;
    if (onImmutableInput) {
      options.onImmutableInput = onImmutableInput;
      metrics.boundedInputs = true;
    }
    if (directory) {
      const { openContentStore } = await import("../../src/cli-cache-directory.ts");
      const store = openContentStore(resolve(directory));
      metrics.objects = {};
      options.trainingObjects = countedStore(store, metrics.objects, "training");
      options.controlObjects = countedStore(store, metrics.objects, "control");
      options.profileObjects = countedStore(store, metrics.objects, "profileUse");
    }
    const pair = await build(bytes, output, { ...options, jobs, control }, main);
    metrics.requestedJobs = jobs;
    metrics.controlMs = pair.controlMs;
    assert(Number.isFinite(metrics.controlMs));
  } else buildExecutable(bytes, output, options, main);
  metrics.pairMs = performance.now() - started;
  metrics.trainedMs = metrics.pairMs - metrics.controlMs;
  return metrics;
}

async function compileLinear(program, settings, graphMs) {
  const start = performance.now();
  const built = await compileInOwnProcess(program, settings, {
    lane: "typescript-check-emit",
    timeoutMs: 7200000,
    nodeArgs: ["--max-old-space-size=12288", "--stack-size=4000", "--heap-growing-percent=15", "--import", "tsx"],
  });
  assert(built.ok, built.error);
  assert.equal(built.compilerPath, "prepared-ir");
  assert.equal(built.target, "linear");
  assert.equal(built.optimized, false);
  return {
    binary: built.binary,
    graphMs,
    compilerProcessMs: performance.now() - start,
    compileMs: built.compileMs,
    abortSites: built.abortSites.length,
  };
}

export async function compileModule(dir, expected, fixture, fieldOrderProfile, checkpoint) {
  const ranking = fieldOrderProfile?.wideFields === "instrument";
  const directory = process.env.JS2_LLVM_OBJECTS;
  const bounded = process.env.JS2_LLVM_BOUNDED_INPUTS;
  const jobs = ranking ? undefined : requestedJobs(process.env.JS2_LLVM_JOBS, directory, bounded);
  let parallel;
  if (jobs) {
    const { buildTrainedExecutable: build } = await import("../../src/native/build-executable.ts");
    assert.equal(typeof build, "function", "this compiler lacks concurrent training");
    parallel = { jobs, build, directory, bounded: bounded === "1" };
  }
  const tool = ranking ? undefined : selectClang(process.env.CC);
  const options = { ...NATIVE_COMPILE, unsupportedCode: "throw" };
  const start = performance.now();
  const program = fixture ? tinyProgram() : await fullProgram();
  const graphMs = performance.now() - start;
  const settings = fieldOrderProfile ? { ...options, fieldOrderProfile } : options;
  const inputs = ranking ? undefined : checkpointInputs(checkpoint, program, settings, expected, tool);
  // Static builds already fingerprint the unranked input for the checkpoint.
  const graph = fieldOrderProfile ? workerInput(program, options) : inputs.worker;
  const training = checkpoint?.training;
  if (training) assert.deepEqual(training.graph, graph, "field training graph or compiler options changed");
  const summary = { options, graph, graphFiles: Object.keys(program.files).length };
  const from = checkpoint?.resume;
  const { binary, ...timings } = from
    ? readCheckpoint(from, inputs, checkpoint.rebuild ? summary : undefined)
    : await compileLinear(program, settings, graphMs);
  const profile = await checkWasm(binary, expected, ranking, fixture ? expected : checkpoint.verification);
  writeFileSync(join(dir, "raw.wasm"), binary, { flag: "wx" });
  const metrics = { ...summary, ...timings };
  if (ranking) return { ...metrics, profile };
  checkpoint.assertCurrent();
  const raw = saveCheckpoint(dir, inputs, binary, timings);
  if (from)
    metrics.resume = {
      from,
      ...(checkpoint.rebuild ? { completed: true } : {}),
      validationMs: performance.now() - start,
    };
  const native = await nativePair(binary, dir, tool, expected.length, parallel);
  return { ...metrics, raw, native };
}
