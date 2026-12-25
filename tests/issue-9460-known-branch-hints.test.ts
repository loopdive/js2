// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9460) What the compiler knows of a branch (`rare`) is in the module it writes, and stays there in an optimized one. */
import { describe, expect, it } from "vitest";
import { emitBinary, emitBinaryWithSourceMap, emitRelocatableBinary } from "../src/emit/binary.js";
import { BRANCH_HINT_SECTION, readBranchHints } from "../src/emit/branch-hint-section.js";
import { applyStaticBranchHints } from "../src/emit/branch-hints.js";
import type { Instr } from "../src/ir/types.js";
import { type OptimizeOptions, optimizeBinaryAsync } from "../src/optimize.js";
import { compile, type Test262CompileOptions } from "../src/test262/test262-prepared-entry.js";
import type { RareArm } from "../src/wasm/model/instructions.js";
import { branchModule, call, get, hintsOf, loop, when, work } from "./helpers/branch-hint-modules.js";

const known = (rare: RareArm, then: Instr[] = work, otherwise: Instr[] = work): Instr =>
  ({ ...when(then, otherwise), rare }) as Instr;

describe("#9460 the hints of the compiler", () => {
  it.each([
    ["a rare then arm", [get, known("then")], [0]],
    ["a rare else arm", [get, known("else")], [1]],
    ["one behind and one in another branch", [get, when([get, known("else")]), get, known("then")], [1, 0]],
  ] satisfies [string, Instr[], number[]][])("tells of %s", (_, body, expected) => {
    expect(hintsOf(emitBinary(branchModule(body)))).toEqual([[1, ...expected]]);
  });

  it("counts imported functions", () => {
    const binary = emitBinary(branchModule([get, known("then")], true));
    expect(hintsOf(binary)).toEqual([[1, 0]]);
    expect(hintsOf(applyStaticBranchHints(binary).binary)).toEqual([[1, 0]]);
  });

  it("tells of code that stands in two places", () => {
    const shared = [get, known("else")];
    const twice = [...shared, get, when(shared, [...work, get, when(shared)])];
    expect(hintsOf(emitBinary(branchModule(twice)))).toEqual([[1, 1, 1, 1]]);
  });

  it("writes the same module with a source map, and no hints in a part of one", () => {
    const module = branchModule([get, known("else")]);
    expect(emitBinaryWithSourceMap(module).binary).toEqual(emitBinary(module));
    expect(hintsOf(emitRelocatableBinary(module).binary)).toEqual([]);
    const start = { types: 0, functions: 1, tags: 0, globals: 0, declaredFuncRefs: 0 };
    expect(Buffer.from(emitBinary(module, start)).includes(BRANCH_HINT_SECTION)).toBe(false);
  });

  it("outranks every guess, and leaves the other branches to the guesses", () => {
    const body = [get, known("else", call), get, when(call), loop([get, known("then", call)])];
    const { binary, hints } = applyStaticBranchHints(emitBinary(branchModule(body)));
    expect(hintsOf(binary)).toEqual([[1, 1, 0, 0]]);
    expect(hints).toBe(3);
    // A second run finds nothing new.
    expect(applyStaticBranchHints(binary).binary).toEqual(binary);
  });
});

describe("#9460 through the optimizer and from a program", () => {
  /** Too much code for a guess to call it rare. */
  const store: Instr[] = [get, get, { op: "i32.store", align: 2, offset: 0 }];
  const large = Array.from({ length: 20 }, () => [...store, ...call]).flat();

  // The optimizer removes the call of an empty function, and turns the test around because its arm is empty then.
  it.each([
    ["keeps what is known of a branch", known("else", call, large), {}, [0]],
    ["keeps the opposite", known("then", call, large), {}, [1]],
    ["finds nothing to say without it", when(call, large), {}, []],
    ["says nothing in a compact program", known("else", call, large), { prefer: "compact" }, []],
  ] satisfies [string, Instr, OptimizeOptions, number[]][])("%s", async (_, branch, options, expected) => {
    const input = emitBinary(branchModule([get, branch]));
    const { binary, optimized } = await optimizeBinaryAsync(input, { level: 4, staticBranchHints: true, ...options });
    expect(optimized).toBe(true);
    expect(hintsOf(binary).flatMap(([, ...directions]) => directions)).toEqual(expected);
  });

  it("knows on linear memory that the element of an array is there", async () => {
    const program = `
      function Total() { this.value = 0; }
      export function run(): number {
        const total = new Total();
        const items = new Array(5);
        for (let i = 0; i < 5; i++) items[i] = i * 1.5;
        for (let i = 0; i < 5; i++) total.value += items[i];
        return total.value;
      }`;
    const options: Test262CompileOptions = {
      allowJs: true,
      skipSemanticDiagnostics: true,
      target: "linear",
      wholeProgram: { kind: "prepared-program-required", version: 1 },
    };
    const { binary } = await compile(program, options);
    const module = new WebAssembly.Module(binary as BufferSource);
    const known = [...readBranchHints(module).values()].flat();
    expect(known.length).toBeGreaterThan(0);
    expect(known.every(({ usually }) => usually === 1)).toBe(true);
    const { run } = new WebAssembly.Instance(module).exports as Record<string, () => number>;
    expect(run!()).toBe(15);
  });
});
