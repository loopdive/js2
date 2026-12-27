// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9927 — inlining and the passes on copies change a function in its columns.
import { describe, expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { irUnitFuncRef } from "../src/ir/callable-bindings.js";
import { asBlockId, irVal, type IrFunction, type IrInstr, type IrValueId } from "../src/ir/nodes.js";
import { inlineSmall } from "../src/ir/passes/inline-small.js";
import { staticArrays } from "../src/ir/passes/static-arrays.js";
import { verifyIrFunction } from "../src/ir/verify.js";
import { createTestIrFunctionIdentityFactory } from "./helpers/ir-identities.js";
import { expectSameAsRead } from "./helpers/packed-columns.js";

const identities = createTestIrFunctionIdentityFactory("issue-9927");
const F64 = irVal({ kind: "f64" });
const I32 = irVal({ kind: "i32" });

function numeric(name: string, body: (b: IrFunctionBuilder, x: IrValueId) => IrValueId): IrFunction {
  const b = new IrFunctionBuilder(identities.next(name), [F64], true, new AllocSiteRegistry());
  const x = b.addParam("x", F64);
  b.openBlock();
  b.terminate({ kind: "return", values: [body(b, x)] });
  return b.finish();
}

const constant = (b: IrFunctionBuilder, value: number) => b.emitConst({ kind: "f64", value }, F64);
const callOf = (b: IrFunctionBuilder, callee: IrFunction, x: IrValueId) => b.emitCall(irUnitFuncRef(callee), [x], F64)!;

/** Has a branch, a slot and a constant. */
const clamped = numeric("clamped", (b, x) => {
  const last = b.declareSlot("last", { kind: "f64" });
  b.emitSlotWrite(last, x);
  return b.emitIfElseValue(
    b.emitBinary("f64.lt", x, constant(b, 3), I32),
    () => b.emitSlotRead(last),
    () => constant(b, 3),
    F64,
  );
});

/** `callee(...callee(x))`, `times` deep. */
const chain = (callee: IrFunction, times: number) =>
  numeric("chain", (b, x) => {
    let value = x;
    for (let time = 0; time < times; time++) value = callOf(b, callee, value);
    return value;
  });

const instrsOf = (fn: IrFunction): readonly IrInstr[] => fn.blocks.flatMap(({ instrs }) => instrs);

describe("#9927 copies in columns", () => {
  it("gives each copy its values and slots, and keeps the columns true", () => {
    const caller = inlineSmall({ functions: [clamped, chain(clamped, 2)] }).functions[1]!;
    expect(verifyIrFunction(caller)).toEqual([]);
    expect(instrsOf(caller).flatMap((i) => (i.kind === "slot.write" ? [i.slotIndex] : []))).toEqual([0, 1]);
    expect(caller.slots!.map(({ index, name }) => [index, name])).toEqual([
      [0, "clamped.last"],
      [1, "clamped.last"],
    ]);
    expectSameAsRead(caller);
  });

  it("copies a function that was itself changed, and leaves the original alone", () => {
    const outer = numeric("outer", (b, x) => callOf(b, clamped, x));
    const before = JSON.stringify(clamped.blocks);
    const { functions } = inlineSmall({ functions: [chain(outer, 2), outer, clamped] });
    expect(instrsOf(functions[0]!).some(({ kind }) => kind === "call")).toBe(false);
    expect(JSON.stringify(clamped.blocks)).toBe(before);
    for (const fn of functions) expectSameAsRead(fn);
  });

  it("renames a use in a block that stands before the one with the call", () => {
    const b = new IrFunctionBuilder(identities.next("late"), [F64], true, new AllocSiteRegistry());
    const x = b.addParam("x", F64);
    b.openBlock();
    const answer = callOf(b, clamped, x);
    b.terminate({ kind: "return", values: [answer] });
    const straight = b.finish();
    const [{ instrs, terminator, ...block }] = straight.blocks as [IrFunction["blocks"][number]];
    const br = (target: number) => ({ kind: "br", branch: { target: asBlockId(target), args: [] } }) as const;
    const blocks = [
      { ...block, instrs: [], terminator: br(2) },
      { ...block, id: asBlockId(1), instrs: [], terminator },
      { ...block, id: asBlockId(2), instrs, terminator: br(1) },
    ];
    const caller = inlineSmall({ functions: [clamped, { ...straight, blocks }] }).functions[1]!;
    expect(instrsOf(caller).some(({ kind }) => kind === "call")).toBe(false);
    expect(verifyIrFunction(caller)).toEqual([]);
  });

  it("writes the elements of an array to its fixed place", () => {
    const b = new IrFunctionBuilder(identities.next("array"), [F64], true, new AllocSiteRegistry());
    const x = b.addParam("x", F64);
    b.openBlock();
    const array = b.emitVecNewFixed([x, constant(b, 2)], F64, { kind: "vec", elementType: F64, nullable: false });
    const index = b.emitConst({ kind: "i32", value: 1 }, I32);
    b.terminate({ kind: "return", values: [x] });
    const plain = b.finish();
    const [block] = plain.blocks;
    const read: IrInstr = { kind: "vec.get", vec: array, index, inBounds: true, result: x, resultType: F64 };
    const value = plain.valueCount as IrValueId;
    const instrs = [...block!.instrs, { ...read, result: value }];
    const terminator = { kind: "return", values: [value] } as const;
    const fn = { ...plain, valueCount: plain.valueCount + 1, blocks: [{ ...block!, instrs, terminator }] };
    const after = staticArrays(fn, () => false, new AllocSiteRegistry());
    expect(instrsOf(after).map(({ kind }) => kind)).toEqual([
      "const",
      "const",
      "buffer.set",
      "const",
      "buffer.set",
      "const",
      "buffer.get",
    ]);
    expect(verifyIrFunction(after)).toEqual([]);
    expectSameAsRead(after);
  });
});
