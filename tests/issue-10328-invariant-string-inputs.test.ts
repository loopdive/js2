// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { describe, expect, it } from "vitest";
import { compilePreparedBenchmark, typedEntryProgram } from "../src/benchmarks/prepared-compile.js";
import { asValueId, type IrInstr } from "../src/ir/core/nodes.js";
import { irIntrinsicFuncRef } from "../src/ir/core/callable-bindings.js";
import { FMOD_FN } from "../src/shared/contracts/number-remainder-helpers.js";
import { PREPARED_NUMBER_TO_STRING } from "../src/ir/program/number-to-string-target.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { hoistInvariants } from "../src/ir/passes/hoist-invariants.js";
import { expectSameAsRead } from "./helpers/packed-columns.js";
import { F64, bin, fn, num, whileLoop, read, write } from "./helpers/slot-ir.js";

const test = bin(80, "f64.lt", 90, 90);
const choice = (fast: number, slow: number): Extract<IrInstr, { kind: "if" }> => ({
  kind: "if",
  cond: asValueId(80),
  then: [{ ...bin(12, "f64.copysign", fast, 90), resultType: F64 }],
  thenValue: asValueId(12),
  else: [
    {
      kind: "call",
      target: irIntrinsicFuncRef(FMOD_FN),
      args: [asValueId(slow), asValueId(11)],
      result: asValueId(13),
      resultType: F64,
    },
  ],
  elseValue: asValueId(13),
  result: asValueId(14),
  resultType: F64,
});
const text = { kind: "string" } as const;
const format: IrInstr = {
  kind: "call",
  target: PREPARED_NUMBER_TO_STRING,
  args: [asValueId(14)],
  result: asValueId(15),
  resultType: text,
};
const prefix: IrInstr = { kind: "string.const", value: "key-", result: asValueId(16), resultType: text };
const joined: IrInstr = {
  kind: "string.concat",
  lhs: asValueId(16),
  rhs: asValueId(15),
  concatMode: "immutable",
  result: asValueId(17),
  resultType: text,
};

describe("#10328 invariant primitive strings", () => {
  it("copies both arms' inputs, keeps their guard and skips formatting and joining on zero trips", () => {
    const input = fn([test, whileLoop([], 80, [num(11, 7), choice(11, 90), format, prefix, joined])]);
    expect(hoistInvariants(input)).toBe(input);
    const out = hoistInvariants(input, true);
    expectSameAsRead(out);
    expect(verifyIrFunction(out)).toEqual([]);
    const ints = out.blocks[0]!.instrs;
    expect(ints.at(-1)).toMatchObject({ kind: "while.loop", body: [num(11, 7)] });
    const guards = ints.filter((i) => i.kind === "if");
    expect(guards.map((i) => i.cond)).toEqual([80, 80, 80]);
    const copy = ints[1]!.result;
    expect(copy).not.toBe(11);
    expect(guards[0]!.then).toMatchObject([{ kind: "if", then: [{ lhs: copy }], else: [{ args: [90, copy] }] }]);
  });
  it.each([
    [10, 90],
    [90, 10],
  ])("keeps a changing input in either arm (%i, %i)", (fast, slow) => {
    const input = fn(
      [test, whileLoop([], 80, [read(10), num(11, 7), choice(fast, slow), format, prefix, joined, write(14)])],
      1,
    );
    expect(hoistInvariants(input, true)).toBe(input);
  });
  it("leaves an effect in the fast arm under the original loop test", () => {
    const branch = choice(11, 90);
    const input = fn([
      test,
      whileLoop([], 80, [num(11, 7), { ...branch, then: [write(90), ...branch.then] }, format, prefix, joined]),
    ]);
    expect(hoistInvariants(input, true)).toBe(input);
  });
  it("moves an exact fallback alone and reuses a literal across joins", () => {
    const branch = choice(11, 90);
    const input = fn([
      test,
      whileLoop([], 80, [
        num(11, 7),
        ...branch.else,
        { ...format, args: [branch.elseValue] },
        prefix,
        joined,
        { ...joined, result: asValueId(18) },
      ]),
    ]);
    const out = hoistInvariants(input, true);
    expectSameAsRead(out);
    expect(verifyIrFunction(out)).toEqual([]);
    expect(out.blocks[0]!.instrs.at(-1)).toMatchObject({ kind: "while.loop", body: [num(11, 7)] });
    expect(out.blocks[0]!.instrs.filter((i) => i.kind === "string.const")).toHaveLength(1);
  });
  it("keeps an owned append in the loop", () => {
    const out = hoistInvariants(
      fn([
        test,
        whileLoop([], 80, [num(11, 7), choice(11, 90), format, prefix, { ...joined, concatMode: "owned-append" }]),
      ]),
      true,
    );
    expect(out.blocks[0]!.instrs.at(-1)).toMatchObject({
      kind: "while.loop",
      body: [num(11, 7), prefix, { kind: "string.concat" }],
    });
  });
});

const source = `export function run(n, seed) {
 let sum = 0;
 for(let i=0; i<n; i++) {
   const key = "prefix-" + seed % 7;
   sum += key.length * 100 + key.charCodeAt(7) + ("vary-" + (seed+i)%7).length;
 }
 return sum;
}`;
it.each(["standalone", "linear"] as const)(
  "preserves numeric conversion and varying operands on %s",
  async (target) => {
    const build = await compilePreparedBenchmark(typedEntryProgram(source, [{ name: "run", arity: 2 }]), {
      target,
      optimizeLevel: 4,
    });
    if (!build.ok) throw Error(build.error);
    const { exports } = new WebAssembly.Instance(new WebAssembly.Module(build.binary as BufferSource));
    (exports.__module_init as (() => void) | undefined)?.();
    const run = exports.run as (n: number, seed: number) => number;
    for (const n of [0, 1, 7])
      for (const seed of [-0, 0, -12, 6, 3.5, 2 ** 65, NaN, Infinity, -Infinity]) {
        let sum = 0;
        for (let i = 0; i < n; i++) {
          const key = "prefix-" + (seed % 7);
          sum += key.length * 100 + key.charCodeAt(7) + ("vary-" + ((seed + i) % 7)).length;
        }
        expect(run(n, seed), String([n, seed])).toBe(sum);
      }
  },
  90000,
);
