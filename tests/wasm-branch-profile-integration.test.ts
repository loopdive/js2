// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, dirname, join } from "node:path";
import { expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { emitBinary } from "../src/emit/binary.js";
import { createEmptyModule, type Instr } from "../src/ir/types.js";
import { compile, compileMulti, type WasmBranchProfile } from "../src/index.js";
import { readBranchHints } from "../src/emit/branch-hint-section.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import {
  applyWasmBranchContexts,
  inspectWasmCode,
  trainWasmBranchContexts,
  withoutBranchHints,
} from "../src/emit/branch-hints.js";

const i32 = { kind: "i32" } as const;
const literal = (value: number): Instr => ({ op: "i32.const", value });
const profile: WasmBranchProfile = {
  schema: "wasmgc-branch-hints-v1",
  functions: [{ name: "branch", opcodes: [32, 4, 65, 5, 65, 11, 11], directions: [1] }],
};
const missing: WasmBranchProfile = { ...profile, functions: [{ ...profile.functions[0]!, name: "no-such-function" }] };
const SECTION = "metadata.code.branch_hint";

function module(withNop = false, functionName = "branch", prefix: Instr[] = []) {
  const mod = createEmptyModule();
  mod.types.push({ kind: "func", params: [i32], results: [i32] });
  mod.functions.push({
    name: functionName,
    typeIdx: 0,
    locals: [],
    exported: true,
    body: [
      ...(withNop ? [{ op: "nop" } as const] : []),
      { op: "local.get", index: 0 },
      { op: "if", blockType: { kind: "val", type: i32 }, then: [...prefix, literal(7)], else: [literal(11)] },
    ],
  });
  mod.exports.push({ name: "branch", desc: { kind: "func", index: 0 } });
  return emitBinary(mod);
}

// A deterministic CLI fixture exposes both optimizer rounds. It accepts a
// replacement module per round or copies its current input if none is set.
async function usingOptimizer<T>(
  stages: readonly (Uint8Array | "decline")[],
  run: (calls: () => { names: boolean; hints: number }[]) => Promise<T>,
): Promise<T> {
  const folder = mkdtempSync(join(tmpdir(), "js2-wasm-branch-profile-"));
  const executable = join(folder, "wasm-opt");
  const log = join(folder, "calls.json");
  writeFileSync(log, "[]");
  for (const [i, stage] of stages.entries()) writeFileSync(join(folder, `stage-${i}`), stage);
  writeFileSync(
    executable,
    `#!/usr/bin/env node
const fs = require('node:fs');
const path = require('node:path');
const args = process.argv.slice(2);
if (args.includes('--help')) process.exit(0);
const log = path.join(__dirname, 'calls.json');
const calls = JSON.parse(fs.readFileSync(log, 'utf8'));
const stage = path.join(__dirname, 'stage-' + calls.length);
const input = fs.readFileSync(args[0]);
const hints = WebAssembly.Module.customSections(new WebAssembly.Module(input), '${SECTION}').length;
calls.push({ names: args.includes('-g'), hints });
fs.writeFileSync(log, JSON.stringify(calls));
const output = fs.existsSync(stage) ? fs.readFileSync(stage) : input;
if (String(output) === 'decline') { console.error('fixture declined the optimizer round'); process.exit(1); }
fs.writeFileSync(args[args.indexOf('-o') + 1], output);
`,
  );
  chmodSync(executable, 0o755);
  const previous = process.env.PATH;
  process.env.PATH = [folder, dirname(process.execPath), "/usr/bin", "/bin"].join(delimiter);
  try {
    return await run(() => JSON.parse(readFileSync(log, "utf8")));
  } finally {
    if (previous === undefined) Reflect.deleteProperty(process.env, "PATH");
    else process.env.PATH = previous;
    rmSync(folder, { recursive: true, force: true });
  }
}

it("attaches branch hints once after the final optimizer round and preserves names throughout", async () => {
  await usingOptimizer([module(true), module()], async (calls) => {
    const result = await optimizeBinaryAsync(module(), { passes: 2, wasmBranchProfile: profile });
    expect(calls()).toEqual([
      { names: true, hints: 0 },
      { names: true, hints: 0 },
    ]);
    expect(result).toMatchObject({ optimized: true, branchHints: 1 });
    expect(result.warning).toBeUndefined();
    const wasm = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.customSections(wasm, SECTION)).toHaveLength(1);
    const { branch } = new WebAssembly.Instance(wasm).exports as { branch: (value: number) => number };
    expect([branch(1), branch(0)]).toEqual([7, 11]);
  });
});

const contexts = trainWasmBranchContexts({
  ...profile,
  functions: Array.from({ length: 4 }, (_, i) => ({ ...profile.functions[0]!, name: `training-${i}` })),
});

it.each(["success", "decline"] as const)("applies contexts to the last stripped round after %s", async (status) => {
  const first = module(true, "");
  const second = module(false, "");
  await usingOptimizer([first, status === "success" ? second : "decline"], async (calls) => {
    const result = await optimizeBinaryAsync(module(), { passes: 2, wasmBranchContexts: contexts });
    expect(calls()).toEqual([
      { names: false, hints: 0 },
      { names: false, hints: 0 },
    ]);
    expect(result).toMatchObject({ optimized: true, branchHints: 1 });
    if (status === "decline") expect(result.warning).toMatch(/fixture declined/);
    else expect(result.warning).toBeUndefined();
    const wasm = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.customSections(wasm, "name")).toHaveLength(0);
    expect(WebAssembly.Module.customSections(wasm, SECTION)).toHaveLength(1);
    const { branch } = new WebAssembly.Instance(wasm).exports as { branch: (value: number) => number };
    expect([branch(1), branch(0)]).toEqual([7, 11]);
  });
});

it("rejects competing branch profiles before running the optimizer", async () => {
  await usingOptimizer([], async (calls) => {
    await expect(
      optimizeBinaryAsync(module(), { wasmBranchProfile: profile, wasmBranchContexts: contexts }),
    ).rejects.toThrow(/wasmBranchProfile and wasmBranchContexts are mutually exclusive/);
    expect(calls()).toEqual([]);
  });
});

it("keeps the stripped output and warns when contexts have insufficient support", async () => {
  await usingOptimizer([], async () => {
    const input = module(false, "");
    const result = await optimizeBinaryAsync(input, { wasmBranchContexts: trainWasmBranchContexts(profile) });
    expect(result).toMatchObject({ binary: input, optimized: true, warning: expect.stringMatching(/did not match/) });
    expect(result.branchHints).toBeUndefined();
  });
});

it("uses unique function directions only when requested, without names or executable changes", async () => {
  const input = module(false, "");
  const matched = trainWasmBranchContexts(profile, { matchFunctions: true });
  expect(trainWasmBranchContexts(profile)).not.toHaveProperty("bodies");
  await usingOptimizer([], async (calls) => {
    const result = await optimizeBinaryAsync(input, { wasmBranchContexts: matched });
    expect(result.branchHints).toBe(1);
    expect(calls()).toEqual([{ names: false, hints: 0 }]);
    expect(withoutBranchHints(result.binary)).toEqual(input);
    const wasm = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.customSections(wasm, "name")).toHaveLength(0);
    const { branch } = new WebAssembly.Instance(wasm).exports as { branch: (value: number) => number };
    expect([branch(1), branch(0)]).toEqual([7, 11]);
  });
});

it("keeps ambiguous training on aggregate votes and respects a matched abstention", () => {
  const input = module(false, "");
  const sample = profile.functions[0]!;
  const duplicate = { ...sample, name: "another" };
  const directions = (functions: WasmBranchProfile["functions"]) => {
    const training = trainWasmBranchContexts({ ...profile, functions }, { matchFunctions: true });
    const { binary } = applyWasmBranchContexts(input, training);
    return readBranchHints(new WebAssembly.Module(binary as BufferSource))
      .get(0)
      ?.map((h) => h.usually);
  };
  expect(directions([sample, duplicate])).toBeUndefined();
  const related = Array.from({ length: 4 }, (_, i) => ({
    ...sample,
    name: `other-${i}`,
    opcodes: [1, ...sample.opcodes],
  }));
  expect(directions(related)).toEqual([1]);
  expect(directions([...related, { ...sample, directions: [null] }])).toBeUndefined();
  expect(directions([...related, { ...sample, directions: [0] }])).toEqual([0]);
  expect(directions([...related, sample, duplicate])).toEqual([1]);
});

it("rejects invalid counts in a consulted vote bucket", () => {
  const input = module(false, "");
  const key = [...contexts.votes.keys()][0]!;
  for (const counts of [[], [-1, 5], [0, NaN], [0.5, 5], [Number.MAX_SAFE_INTEGER, 1]]) {
    const votes = new Map(contexts.votes);
    votes.set(key, counts as [number, number]);
    expect(() => applyWasmBranchContexts(input, { ...contexts, votes })).toThrow(/invalid Wasm branch votes/);
  }
});

it("rejects malformed or incomplete directions before writing a matched hint", () => {
  const input = module(false, "");
  const key = profile.functions[0]!.opcodes.join(",");
  for (const bits of [[], [2], Array(1)]) {
    const bodies = new Map([[key, bits]]);
    expect(() => applyWasmBranchContexts(input, { ...contexts, bodies })).toThrow(/invalid Wasm branch profile/);
  }
});

it("retains optimized bytes on stale or malformed profiles and preserves ordinary defaults", async () => {
  await usingOptimizer([], async (calls) => {
    const input = module();
    const plain = await optimizeBinaryAsync(input);
    const stale = await optimizeBinaryAsync(input, { wasmBranchProfile: missing });
    const malformed = await optimizeBinaryAsync(input, {
      wasmBranchProfile: { ...profile, functions: [{ ...profile.functions[0]!, directions: [] }] },
    });
    expect(calls()).toEqual([
      { names: false, hints: 0 },
      { names: true, hints: 0 },
      { names: true, hints: 0 },
    ]);
    expect(plain.binary).toEqual(input);
    expect(plain.warning).toBeUndefined();
    expect(plain.branchHints).toBeUndefined();
    expect(stale).toMatchObject({ binary: input, optimized: true, warning: expect.stringMatching(/did not match/) });
    expect(malformed).toMatchObject({
      binary: input,
      optimized: true,
      warning: expect.stringMatching(/was not applied/),
    });
  });
});

it("preserves the last successful round and its warning when a later round declines", async () => {
  await usingOptimizer([module(), "decline"], async (calls) => {
    const result = await optimizeBinaryAsync(module(true), { passes: 2, wasmBranchProfile: profile });
    expect(calls()).toHaveLength(2);
    expect(result).toMatchObject({
      optimized: true,
      branchHints: 1,
      warning: expect.stringMatching(/fixture declined/),
    });
    const wasm = new WebAssembly.Module(result.binary as BufferSource);
    expect(WebAssembly.Module.customSections(wasm, SECTION)).toHaveLength(1);
  });
});

it("forwards profiles through both compiler entries and the Prepared benchmark wrapper", async () => {
  await usingOptimizer([], async (calls) => {
    const source = "export function branch(n: number): number { return n ? 7 : 11; }";
    const opts = { optimize: 1 as const, wasmBranchProfile: missing };
    const single = await compile(source, opts);
    const multi = await compileMulti({ "entry.ts": source }, "entry.ts", opts);
    for (const result of [single, multi]) {
      expect(result.success, JSON.stringify(result.errors)).toBe(true);
      expect(result.errors.some((e) => e.severity === "warning" && e.message.includes("did not match"))).toBe(true);
      expect(WebAssembly.validate(result.binary as BufferSource)).toBe(true);
    }
    const program = typedEntryProgram("export function branch(n) { return n ? 7 : 11; }", [
      { name: "branch", arity: 1 },
    ]);
    const training = await compilePreparedBenchmark(program, {
      target: "standalone",
      optimizeLevel: 1,
      preserveNames: true,
    });
    expect(training).toMatchObject({ ok: true, optimized: true });
    const bench = await compilePreparedBenchmark(program, {
      target: "standalone",
      optimizeLevel: 1,
      wasmBranchProfile: missing,
    });
    expect(bench).toMatchObject({ ok: true, optimized: true, optimizeWarning: expect.stringMatching(/did not match/) });
    const skipped = await compilePreparedBenchmark(program, { target: "standalone", wasmBranchProfile: missing });
    expect(skipped).toMatchObject({
      ok: true,
      optimized: false,
      optimizeWarning: expect.stringMatching(/optimizeLevel/),
    });
    expect(calls()).toEqual(Array.from({ length: 4 }, () => ({ names: true, hints: 0 })));
  });
});

it("keeps an outlined arm even if no branch receives a prediction", async () => {
  const input = module(
    false,
    "branch",
    Array.from({ length: 48 }, () => ({ op: "nop" })),
  );
  const { name, opcodes } = inspectWasmCode(input).functions[0]!;
  await usingOptimizer([input], async () => {
    const result = await optimizeBinaryAsync(input, {
      wasmBranchProfile: {
        schema: profile.schema,
        functions: [{ name, opcodes, directions: [null], coldArms: [1] }],
      },
    });
    expect(result.warning).toBeUndefined();
    expect(result.branchHints).toBe(0);
    expect(inspectWasmCode(result.binary).functions).toHaveLength(2);
  });
});
