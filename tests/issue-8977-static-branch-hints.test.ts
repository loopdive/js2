// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import {
  compilePreparedBenchmark,
  type PreparedBenchmarkOptions,
  typedEntryProgram,
} from "../src/benchmarks/prepared-compile.js";
import { emitBinary } from "../src/emit/binary.js";
import {
  applyStaticBranchHints,
  applyWasmBranchProfile,
  inspectWasmCode,
  type WasmBranchProfile,
  withoutBranchHints,
} from "../src/emit/branch-hints.js";
import { createEmptyModule, type Instr } from "../src/ir/types.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { emittedFunctionBodies } from "../src/wasm/code-immediates.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";

const i32 = { kind: "i32" } as const;
const empty = { kind: "empty" } as const;
const literal = (value: number): Instr => ({ op: "i32.const", value });
const get: Instr = { op: "local.get", index: 0 };
const keep: Instr = { op: "local.tee", index: 0 };
const work: Instr[] = [{ op: "nop" }];
const call: Instr[] = [{ op: "call", funcIdx: 0 }];
const trap: Instr[] = [{ op: "unreachable" }];
const raise: Instr[] = [{ op: "throw", tagIdx: 0 }];
const callValue: Instr = { op: "call_ref", typeIdx: 0 };
const loop = (body: Instr[]): Instr => ({ op: "loop", blockType: empty, body });
const goOn: Instr = { op: "br", depth: 1 };
const goRound: Instr = { op: "br", depth: 0 };
const when = (then: Instr[], otherwise?: Instr[]): Instr => ({
  op: "if",
  blockType: empty,
  then,
  ...(otherwise ? { else: otherwise } : {}),
});

/** Function 0 of the module (`leaf`, imported or not) is what an arm calls. `run` holds the branch under test. */
function fixture(body: Instr[], imported = false) {
  const mod = createEmptyModule();
  mod.types.push({ kind: "func", params: [], results: [] }, { kind: "func", params: [i32], results: [i32] });
  mod.tags.push({ name: "error", typeIdx: 0 });
  mod.memories.push({ min: 1 });
  // Only an imported function takes a place in the numbering of functions.
  if (imported)
    mod.imports.push(
      { module: "host", name: "flag", desc: { kind: "global", type: i32, mutable: false } },
      { module: "host", name: "leaf", desc: { kind: "func", typeIdx: 0 } },
    );
  else mod.functions.push({ name: "leaf", typeIdx: 0, locals: [], exported: false, body: [] });
  mod.functions.push({ name: "run", typeIdx: 1, locals: [], exported: true, body: [...body, literal(7)] });
  mod.exports.push({ name: "run", desc: { kind: "func", index: 1 } });
  return emitBinary(mod);
}

const SECTION = "metadata.code.branch_hint";
/**
 * The section's rows as `[function, direction, direction, ...]`, each at the offset of an `if` or a `br_if`. Every number
 * of a small module fits in one byte.
 */
function hintsOf(binary: Uint8Array) {
  const module = new WebAssembly.Module(binary as BufferSource);
  const [payload] = WebAssembly.Module.customSections(module, SECTION);
  if (!payload) return [];
  const bodies = [...emittedFunctionBodies(binary)];
  const imported = WebAssembly.Module.imports(module).filter(({ kind }) => kind === "function").length;
  const bytes = [...new Uint8Array(payload)];
  const next = () => bytes.shift()!;
  return Array.from({ length: next() }, () => {
    const index = next();
    const directions = Array.from({ length: next() }, () => {
      expect([0x04, 0x0d]).toContain(bodies[index - imported]![next()]);
      expect(next()).toBe(1); // size of the hint
      return next();
    });
    return [index, ...directions];
  });
}
const directions = (body: Instr[]) => hintsOf(applyStaticBranchHints(fixture(body)).binary);

describe("#8977, #9402 static branch hints", () => {
  it.each([
    ["the then arm traps", [get, when(trap, work)], 0],
    ["the else arm traps", [get, when(work, trap)], 1],
    ["a then arm without an else throws", [get, when(raise)], 0],
    ["the else arm throws", [get, when(work, raise)], 1],
    ["only the then arm calls", [get, when(call, work)], 0],
    ["only the else arm calls", [get, when(work, call)], 1],
    ["only the then arm calls a function value", [get, when([{ op: "ref.null", typeIdx: 0 }, callValue], work)], 0],
    [
      "the arm with the call leaves a block that is no loop",
      [{ op: "block", blockType: empty, body: [get, when([...call, goOn])] }],
      0,
    ],
    [
      "a then arm without an else calls in a nested block",
      [get, when([{ op: "block", blockType: empty, body: call }])],
      0,
    ],
    ["one arm traps after a call, the other calls", [get, when([...call, ...trap], call)], 0],
    ["the arm with the call is the one that goes on", [get, when(call, trap)], 1],
    ["the arm with the call leaves the loop", [loop([get, when(call, [goOn])])], 0],
  ] satisfies [string, Instr[], number][])("guesses the other arm when %s", (_, body, direction) => {
    expect(directions(body)).toEqual([[1, direction]]);
  });

  it.each([
    ["then arm that calls", [loop([get, when([...call, goOn])])], 1],
    ["else arm that calls", [loop([get, when(work, [...call, goOn])])], 0],
    ["then arm beside one that calls", [loop([get, when([...work, goOn], call)])], 1],
    ["then arm behind the test for a missing value", [loop([get, { op: "i32.eqz" }, when([...work, goOn])])], 1],
  ] satisfies [string, Instr[], number][])("takes a %s and closes the loop for its body", (_, body, hint) => {
    expect(directions(body)).toEqual([[1, hint]]);
  });

  const word: Instr[] = [get, { op: "i64.extend_i32_u" }, { op: "i64.const", value: 3n }];
  it.each([
    ["a value is of a kind", [get, literal(3), { op: "i32.eq" }], 1],
    ["a value is not of a kind", [get, literal(3), { op: "i32.ne" }], 0],
    ["a kind is in a range", [get, literal(3), { op: "i32.le_u" }], 1],
    ["a kind is behind a range", [get, literal(3), { op: "i32.gt_u" }], 0],
    ["a flag is set", [get, literal(4), { op: "i32.and" }], 0],
    ["a whole value is null", [...word, { op: "i64.eq" }], 0],
    ["a number is small", [...word, { op: "i64.lt_u" }], 1],
    ["nothing is there", [get, { op: "i32.eqz" }], 0],
    ["a whole value is zero", [get, { op: "i64.extend_i32_u" }, { op: "i64.eqz" }], 0],
    ["two facts are true", [get, get, { op: "i32.and" }], 1],
    ["a value is of a kind, and keeps the answer", [get, literal(3), { op: "i32.eq" }, keep], 1],
    ["an object is loaded and kept", [get, { op: "i32.load", align: 2, offset: 0 }, keep], 1],
  ] satisfies [string, Instr[], number][])("knows the usual answer of the test whether %s", (_, test, direction) => {
    expect(directions([...test, when(work, work)])).toEqual([[1, direction]]);
    // It outranks a call in one arm, not a trap or the body of a loop.
    expect(directions([...test, when(call, work)])).toEqual([[1, direction]]);
    expect(directions([...test, when(work, call)])).toEqual([[1, direction]]);
    expect(directions([...test, when(trap, work)])).toEqual([[1, 0]]);
    expect(directions([...test, when(work, trap)])).toEqual([[1, 1]]);
    expect(directions([loop([...test, when([...call, goOn])])])).toEqual([[1, 1]]);
  });

  const nops = (count: number): Instr[] => Array.from({ length: count }, () => ({ op: "nop" }));
  const missing: Instr[] = [get, { op: "i32.eqz" }];
  it.each([
    ["a usual answer", [...missing, when(nops(40))], [...missing, when(nops(41))], 0],
    ["the only call", [get, when(work, [...nops(39), ...call])], [get, when(work, [...nops(40), ...call])], 1],
    ["a nested if", [...missing, when([get, when(nops(38))])], [...missing, when([get, when(nops(39))])], 0],
  ] satisfies [string, Instr[], Instr[], number][])("makes no large arm rare for %s", (_, small, large, direction) => {
    expect(directions(small)).toEqual([[1, direction]]);
    expect(directions(large)).toEqual([]);
  });

  it("makes a large arm rare that traps or leaves the loop, and a large one likely", () => {
    expect(directions([get, when([...nops(41), ...trap])])).toEqual([[1, 0]]);
    expect(directions([loop([get, when([goRound], nops(41))])])).toEqual([[1, 1]]);
    expect(directions([...missing, when(work, nops(41))])).toEqual([[1, 0]]);
  });

  it("expects a br_if to leave with the value it carries", () => {
    const found: Instr = { op: "block", blockType: { kind: "val", type: i32 }, body: [get, get] };
    found.body.push({ op: "br_if", depth: 0 }, { op: "drop" }, ...call, literal(1));
    expect(directions([found, { op: "drop" }])).toEqual([[1, 1]]);
  });

  it("expects any other br_if to stay", () => {
    const left: Instr = { op: "block", blockType: empty, body: [get, { op: "br_if", depth: 0 }, ...call] };
    expect(directions([left])).toEqual([[1, 0]]);
  });

  it("does not take an arm for the body of a loop that goes on behind it", () => {
    expect(directions([loop([get, when([...call, goOn]), ...work])])).toEqual([[1, 0]]);
  });

  it.each([
    ["neither arm stops or calls", [get, when(work, work)]],
    ["it compares two values", [get, get, { op: "i32.eq" }, when(work, work)]],
    ["an index or an address is below a limit", [get, get, { op: "i32.lt_u" }, when(work, work)]],
    ["it tests a loaded value that nobody keeps", [get, { op: "i32.load", align: 2, offset: 0 }, when(work, work)]],
    ["the comparison answers either way", [get, literal(3), { op: "i32.lt_s" }, when(work, work)]],
    ["both arms call", [get, when(call, call)]],
    ["both arms stop", [get, when(trap, raise)]],
    // `unreachable` behind the end of a block that never goes on is no trap.
    [
      "an arm goes round a loop until it returns",
      [get, when([loop([get, when([literal(7), { op: "return" }]), goRound]), ...trap], work)],
    ],
    ["a br_if goes round a loop", [loop([...work, get, { op: "br_if", depth: 0 }])]],
  ] satisfies [string, Instr[]][])("makes no guess when %s", (_, body) => {
    const binary = fixture(body);
    expect(applyStaticBranchHints(binary).binary).toBe(binary);
  });

  it("sees a trap in an inner arm as no end of the outer one, and its call as a call of the outer one", () => {
    expect(directions([get, when([get, when(trap)], work)])).toEqual([[1, 0]]);
    expect(directions([get, when([get, when(call)], work)])).toEqual([[1, 0, 0]]);
  });

  it.each([
    ["an if whose arms both stop", when(trap, raise)],
    ["a block that stops", { op: "block", blockType: empty, body: trap }],
  ] satisfies [string, Instr][])("sees the end of the function in %s with nothing behind it", (_, inner) => {
    const flag = inner.op === "if" ? [get] : [];
    expect(directions([get, when([...flag, inner, ...trap], work)])).toEqual([[1, 0]]);
  });

  it("counts imported functions in the numbering of the section", () => {
    const { binary } = applyStaticBranchHints(fixture([get, when(call)], true));
    expect(hintsOf(binary)).toEqual([[1, 0]]);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource), {
      host: { flag: 1, leaf() {} },
    });
    expect([0, 1].map(exports.run as (flag: number) => number)).toEqual([7, 7]);
  });
});

const copy = 'fs.copyFileSync(args[0], args[args.indexOf("-o") + 1]);';
/** A profile that says the opposite of the static rules for the only branch of `binary`. */
function trained(binary: Uint8Array): WasmBranchProfile {
  const functions = inspectWasmCode(withoutBranchHints(binary)).functions.map(({ name, opcodes, offsets }) => ({
    name,
    opcodes,
    directions: offsets.map(() => 1 as const),
  }));
  return { schema: "wasmgc-branch-hints-v1", functions };
}

describe("#8977 optimizeBinaryAsync", () => {
  const input = fixture([get, when(call)]);
  const staticBranchHints = true;

  it("adds static hints, and a trained profile replaces them", async () => {
    await withFakeWasmOpt(copy, async () => {
      const plain = await optimizeBinaryAsync(input, { staticBranchHints });
      expect(plain).toMatchObject({ optimized: true, branchHints: 1 });
      expect(plain.warning).toBeUndefined();
      expect(hintsOf(plain.binary)).toEqual([[1, 0]]);
      for (const binary of [input, plain.binary]) {
        const result = await optimizeBinaryAsync(binary, { staticBranchHints, wasmBranchProfile: trained(input) });
        expect(hintsOf(result.binary)).toEqual([[1, 1]]);
      }
    });
  });

  it.each([
    ["nobody asks for them", {}],
    ["the build is a compact one", { staticBranchHints, prefer: "compact" }],
  ] as const)("adds none where %s, not even for a profile that does not fit", async (_, options) => {
    const stale = trained(fixture([get, when(work, call)]));
    for (const profile of [{}, { wasmBranchProfile: stale }]) {
      const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(input, { ...options, ...profile }));
      expect(result).toMatchObject({ optimized: true, binary: input });
      expect(result.branchHints).toBeUndefined();
    }
  });

  it("leaves hints alone that an earlier run left in the module", async () => {
    const { binary } = applyWasmBranchProfile(input, trained(input));
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(binary, { staticBranchHints }));
    expect(result.binary).toEqual(binary);
    expect(() => applyWasmBranchProfile(binary, trained(input))).toThrow(/already present/);
  });

  it("uses the static hints where a trained profile does not fit, and says so", async () => {
    const stale = trained(fixture([get, when(work, call)]));
    const options = { staticBranchHints, wasmBranchProfile: stale };
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(input, options));
    expect(hintsOf(result.binary)).toEqual([[1, 0]]);
    expect(result.warning).toMatch(/^Wasm branch profile/);
  });

  it.each([
    // wasm-opt makes them of a copy or a fill of 16 bytes: i32.const 0, v128.const 0, v128.store.
    ["behind vector operations", [0x41, 0, 0xfd, 0x0c, ...Array<number>(16).fill(0), 0xfd, 0x0b, 4, 0], [0x00]],
    ["whose arm throws a caught value again", [], [0xd0, 0x69, 0x0a]],
  ])("hints a branch %s", (_, before, arm) => {
    const body = [0, ...before, 0x20, 0, 0x04, 0x40, ...arm, 0x0b, 0x0b];
    expect(hintsOf(applyStaticBranchHints(handwritten(body)).binary)).toEqual([[0, 0]]);
  });

  it.each([
    ["has no code section", input.subarray(0, 8)],
    // i32x4.splat and i32x4.all_true, which the decoder does not know.
    [
      "uses an instruction the decoder does not know",
      handwritten([0, 0x20, 0, 0xfd, 0x11, 0xfd, 0xa3, 1, 0x04, 0x40, 0x00, 0x0b, 0x0b]),
    ],
  ])("ships a module as it is, without a warning, when it %s", async (_, binary) => {
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(binary, { staticBranchHints }));
    expect(result).toEqual({ binary: Uint8Array.from(binary), optimized: true });
  });

  it("keeps the module and says nothing when no optimizer round succeeds", async () => {
    const result = await withFakeWasmOpt("process.exit(1);", () => optimizeBinaryAsync(input, { staticBranchHints }));
    expect(result).toMatchObject({ optimized: false, binary: input });
    expect(result.branchHints).toBeUndefined();
  });

  it("hints an optimized program on linear memory only, and keeps its results", async () => {
    const program = typedEntryProgram(
      `export function run(n) {
        const seen = [];
        for (let i = 0; i < n; i++) if (i % 3) seen.push("item " + i);
        return seen.join().length;
      }`,
      [{ name: "run", arity: 1 }],
    );
    const build = async (options: PreparedBenchmarkOptions) => {
      const result = await compilePreparedBenchmark(program, options);
      if (!result.ok) throw new Error(result.error);
      return result;
    };
    const plain = await build({ target: "linear" });
    const hinted = await build({ target: "linear", optimizeLevel: 1 });
    expect(hinted.branchHints).toBeGreaterThan(0);
    expect((await build({ target: "standalone", optimizeLevel: 1 })).branchHints).toBeUndefined();
    const [a, b] = [plain, hinted].map(({ binary }) => {
      const { run, __module_init } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource))
        .exports as Record<string, (n?: number) => number>;
      __module_init?.();
      return [0, 1, 2, 50].map((n) => run!(n));
    });
    expect(b).toEqual(a);
  });
});

/** A module with a memory and one function of `body`, which takes an i32. */
function handwritten(body: number[]) {
  const section = (id: number, payload: number[]) => [id, payload.length, ...payload];
  return Uint8Array.from([
    ...[0, 0x61, 0x73, 0x6d, 1, 0, 0, 0],
    ...section(1, [1, 0x60, 1, 0x7f, 0]),
    ...section(3, [1, 0]),
    ...section(5, [1, 0, 1]),
    ...section(10, [1, body.length, ...body]),
  ]);
}
