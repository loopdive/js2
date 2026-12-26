// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** #9403: functions that nobody calls make half of the functions small, so that V8 inlines as much as it can. */
import { describe, expect, it } from "vitest";
import { emitBinary } from "../src/emit/binary.js";
import { recordBranchProfile } from "./dogfood/wasmgc-cold-if.js";
import { inspectWasmCode } from "../src/emit/branch-hints.js";
import { withFullInliningBudget } from "../src/emit/inlining-budget.js";
import { generateSourceMap, sourceMapEntries, type SourceMapV3 } from "../src/emit/sourcemap.js";
import { readCustomSections } from "../src/emit/wasm-sections.js";
import { createEmptyModule, type Instr } from "../src/ir/types.js";
import { optimizeBinaryAsync } from "../src/optimize.js";
import { emittedFunctionBodies } from "../src/wasm/code-immediates.js";
import { withFakeWasmOpt } from "./helpers/fake-wasm-opt.js";

const i32 = { kind: "i32" } as const;
/** V8's limit, `kSmallFunctionThreshold` in src/wasm/module-decoder-impl.h. */
const SMALL = 50;

/**
 * Functions `f0`, `f1`, … with bodies of these many bytes. Each one returns its parameter plus `index % 64`. Their type
 * comes after `structs` others.
 */
function program(sizes: readonly number[], structs = 1): Uint8Array {
  const mod = createEmptyModule();
  for (let i = 0; i < structs; i++) mod.types.push({ kind: "struct", name: `s${i}`, fields: [] });
  mod.types.push({ kind: "func", params: [i32], results: [i32] });
  sizes.forEach((size, index) => {
    // The locals vector, the three instructions and `end` take seven bytes.
    const body: Instr[] = Array.from({ length: size - 7 }, () => ({ op: "nop" }));
    body.push({ op: "local.get", index: 0 }, { op: "i32.const", value: index % 64 }, { op: "i32.add" });
    mod.functions.push({ name: `f${index}`, typeIdx: structs, locals: [], exported: true, body });
    mod.exports.push({ name: `f${index}`, desc: { kind: "func", index } });
  });
  return emitBinary(mod);
}

const sizesOf = (binary: Uint8Array): number[] => [...emittedFunctionBodies(binary)].map(({ length }) => length);
const addedTo = (binary: Uint8Array): number[] =>
  sizesOf(withFullInliningBudget(binary).binary).slice(sizesOf(binary).length);

describe("#9403 withFullInliningBudget", () => {
  it.each([
    ["no small function", [60, 70, 80], 3],
    ["a body one byte too long", [SMALL], 1],
    ["fewer than half", [60, 60, 60, SMALL - 1], 2],
    ["exactly half", [60, SMALL - 1], 0],
    ["more than half", [60, 10, 10], 0],
    ["no functions", [], 0],
  ])("fills up a module with %s", (_, sizes, missing) => {
    const input = program(sizes);
    expect(sizesOf(input)).toEqual(sizes);
    const { binary, moved } = withFullInliningBudget(input);
    expect(addedTo(input)).toEqual(Array(missing).fill(3));
    if (!missing) expect({ binary, moved }).toEqual({ binary: input, moved: 0 });
    const after = sizesOf(binary);
    expect(after.filter((size) => size < SMALL).length * 2).toBeGreaterThanOrEqual(after.length);
  });

  it("keeps the functions, their numbers and their names", () => {
    const input = program([60, 70, 80, 20]);
    const { binary, moved } = withFullInliningBudget(input);
    expect([...emittedFunctionBodies(binary)].slice(0, 4)).toEqual([...emittedFunctionBodies(input)]);
    const [first] = emittedFunctionBodies(input);
    expect(Buffer.from(binary).indexOf(first!)).toBe(Buffer.from(input).indexOf(first!) + moved);
    const names = (module: Uint8Array) =>
      readCustomSections(module, "a test").map(({ name, payload }) => [name, payload]);
    expect(names(input).length).toBeGreaterThan(0);
    expect(names(binary)).toEqual(names(input));
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(binary as BufferSource));
    expect([0, 1, 2, 3].map((n) => (exports[`f${n}`] as (x: number) => number)(10))).toEqual([10, 11, 12, 13]);
  });

  it("handles counts and types that need more than one byte", () => {
    const sizes = Array<number>(130).fill(60);
    const { binary } = withFullInliningBudget(program(sizes, 200));
    expect(sizesOf(binary)).toEqual([...sizes, ...Array<number>(130).fill(3)]);
    expect(WebAssembly.validate(binary as BufferSource)).toBe(true);
  });

  it("is a step that changes nothing when it runs again", () => {
    const { binary } = withFullInliningBudget(program([60, 70, 80]));
    expect(withFullInliningBudget(binary)).toEqual({ binary, moved: 0 });
  });

  it("leaves the added functions out of what a branch profile counts", () => {
    const input = program([60, 70, 80]);
    const { binary } = withFullInliningBudget(input);
    const run = (e: WebAssembly.Exports) => expect((e.f2 as CallableFunction)(10)).toBe(12);
    const profile = (wasm: Uint8Array) => recordBranchProfile(wasm, [run, run]);
    expect(inspectWasmCode(binary).functions).toHaveLength(6);
    const padded = profile(binary);
    expect(padded).toEqual(profile(input));
    expect(padded.functions.map(({ name }) => name)).toEqual(["f0", "f1", "f2"]);
  });
});

describe("#9403 optimizeBinaryAsync", () => {
  const input = program([60, 70, 80]);
  const copy = 'const at = (flag) => args[args.indexOf(flag) + 1];\nfs.copyFileSync(args[0], at("-o"));';

  it.each([
    ["by default", {}, 6],
    ["in a fast build", { prefer: "fast" }, 6],
    ["not in a compact build", { prefer: "compact" }, 3],
  ] as const)("adds functions %s", async (_, options, functions) => {
    const result = await withFakeWasmOpt(copy, () => optimizeBinaryAsync(input, options));
    expect(result.optimized).toBe(true);
    expect(sizesOf(result.binary)).toHaveLength(functions);
  });

  it("adds none to a module that the optimizer could not read", async () => {
    const result = await withFakeWasmOpt("process.exit(1);", () => optimizeBinaryAsync(input));
    expect(result).toMatchObject({ optimized: false, binary: input });
  });

  it("moves the places of a source map with the code", async () => {
    const [first] = emittedFunctionBodies(input);
    const wasmOffset = Buffer.from(input).indexOf(first!);
    const sourcePos = { file: "m.ts", line: 3, column: 4 };
    const text = JSON.stringify(generateSourceMap([{ wasmOffset, sourcePos }], new Map([["m.ts", "text"]])));
    const withMap = `${copy}\nfs.copyFileSync(at("--input-source-map"), at("--output-source-map"));`;
    const result = await withFakeWasmOpt(withMap, () =>
      optimizeBinaryAsync(input, { sourceMap: { text, url: "m.map" } }),
    );
    const [place] = sourceMapEntries(JSON.parse(result.sourceMap!) as SourceMapV3);
    expect(place!.sourcePos).toMatchObject(sourcePos);
    expect(Buffer.from(result.binary).indexOf(first!)).toBe(place!.wasmOffset);
    expect(place!.wasmOffset).toBeGreaterThan(wasmOffset);
  });
});
