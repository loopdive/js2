// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import {
  compilePreparedBenchmark,
  compileSharedBenchmark,
  type PreparedBenchmarkOptions,
} from "../src/benchmarks/prepared-compile.js";
import {
  type CallTargetProfile,
  registerCallTargetProfile,
  preparedGuardedCallHeat,
} from "../src/backend/wasmgc/program/call-target-profile.js";
import { countsCalls, recordGuardedCalls } from "./dogfood/wasmgc-call-targets.js";
import { compileMultiAfterRpc } from "./helpers/prepared-compile-after-rpc.js";

const subject = `
var Reader = function() {};
var methods = Reader.prototype;
methods.read = function(input) { return input; };
var reader = new Reader();
var seen = 0;
/** @returns {number} */
export function left() { return +reader.read(41); }
/** @returns {number} */
export function right() { return +reader.read(42); }
/** @returns {number} */
export function replace() {
  reader.read = function() { return ++seen; };
  return +reader.read(0);
}
`;
const driver = `import {left,right,replace} from "./subject.mjs";
export function a():number {return +left();}
export function b():number {return +right();}
export function change():number {return +replace();}`;

const program = { files: { "subject.mjs": subject, "driver.ts": driver }, entry: "driver.ts" };
const empty = { schema: "prepared-call-targets-v1", sites: [] } as const;

async function build(callTargetProfiling?: CallTargetProfile) {
  const result = await compileMultiAfterRpc(program.files, program.entry, {
    backend: "wasmgc",
    target: "standalone",
    deferTopLevelInit: true,
    optimize: false,
    sourceMap: false,
    allowJs: true,
    skipSemanticDiagnostics: true,
    wholeProgram: { kind: "prepared-program-required", version: 1 },
    callTargetProfiling,
  });
  if (!result.success) throw new Error(JSON.stringify(result.errors));
  return result.binary;
}

const initialize = (e: WebAssembly.Exports) => (e.__module_init as () => void)();
const workload = (a: number, b: number) => (e: WebAssembly.Exports) => {
  for (let i = 0; i < a; i++) expect((e.a as () => number)()).toBe(41);
  for (let i = 0; i < b; i++) expect((e.b as () => number)()).toBe(42);
};

function replaceMethod() {
  let seen = 0;
  return (e: WebAssembly.Exports) => {
    for (const key of ["change", "a", "b"]) expect((e[key] as () => number)()).toBe(++seen);
  };
}

it("attributes warm guarded calls to their source operands and counts no replacements", async () => {
  const training = await build({ ...empty, instrumentGuardedCalls: true });
  expect(countsCalls(training)).toBe(true);
  const runs = [workload(32, 11), workload(35, 7)];
  const profile = recordGuardedCalls(training, runs, initialize);
  expect(profile.sites.map((s) => s.targets[0]!.hits).sort((a, b) => a - b)).toEqual([18, 67]);
  expect(new Set(profile.sites.map((s) => s.targets[0]!.unitId)).size).toBe(1);
  expect(recordGuardedCalls(training, [replaceMethod()], initialize).sites).toEqual([]);
  const [left] = recordGuardedCalls(training, [workload(1, 0)], initialize).sites;
  const target = left!.targets[0]!;
  function heat(sourceSha256: string) {
    const types: never[] = [];
    const sources = new Map(
      profile.sites.map((s) => [s.unitId, { sourceId: s.sourceId, sourceSha256: s.sourceSha256 }]),
    );
    sources.set(target.unitId, { sourceId: target.sourceId, sourceSha256 });
    registerCallTargetProfile(types, profile, sources, () => ({ conditionalReadKey: "value" }));
    return preparedGuardedCallHeat(types)?.get(left!.unitId)?.get(left!.value)?.get(target.unitId)?.hits;
  }
  expect(heat(target.sourceSha256)).toBe(67);
  expect(heat("0".repeat(64))).toBeUndefined();
  const unexpected = () => {
    throw new Error("unexpected workload");
  };
  for (const binary of [await build(), await build(profile)]) {
    expect(countsCalls(binary)).toBe(false);
    expect(() => recordGuardedCalls(binary, [unexpected], initialize)).toThrow(/instrumented/);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(binary)));
    initialize(exports);
    replaceMethod()(exports);
  }
}, 60000);

describe.each(["instrumentGuardedCalls", "instrumentCallbackCalls"] as const)("#10262 %s", (option) => {
  const callTargetProfiling = { ...empty, [option]: true } as const;
  const incompatible = [
    { target: "linear" },
    { target: "wasi" },
    { target: "standalone", usesPage: true },
    { target: "standalone", optimizeLevel: 1 },
    { target: "standalone", optimizer: "llvm" },
  ] as const satisfies readonly PreparedBenchmarkOptions[];

  it.each(incompatible)("refuses training with %j", async (options) => {
    const build = await compilePreparedBenchmark(program, {
      ...options,
      callTargetProfiling,
    });
    expect(build).toMatchObject({
      ok: false,
      target: options.target,
      stage: "refused",
      error: expect.stringMatching(/call[- ]target/i),
    });
  });
});

it("trains the standalone benchmark and preserves replaced methods in the optimized build", async () => {
  const training = await compilePreparedBenchmark(program, {
    target: "standalone",
    callTargetProfiling: { ...empty, instrumentGuardedCalls: true, instrumentCallbackCalls: true },
    truthinessProfiling: { mode: "map" },
  });
  if (!training.ok) throw new Error(training.error);
  expect(training.optimized).toBe(false);
  const read = workload(32, 17);
  const profile = recordGuardedCalls(training.binary, [read]);
  expect(profile.sites.map((site) => site.targets[0]!.hits).sort((a, b) => a - b)).toEqual([17, 32]);
  const replay = await compilePreparedBenchmark(program, {
    target: "standalone",
    optimizeLevel: 1,
    callTargetProfiling: profile,
  });
  if (!replay.ok) throw new Error(replay.error);
  expect(replay.optimized).toBe(true);
  expect(() => recordGuardedCalls(replay.binary, [], undefined, true)).toThrow(/instrumented/);
  const shared = await compileSharedBenchmark(program, { callTargetProfiling: profile });
  for (const result of [replay, shared.standalone, shared.linear]) {
    if (!result.ok) throw new Error(result.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(Uint8Array.from(result.binary)));
    read(exports);
    replaceMethod()(exports);
  }
}, 60_000);
