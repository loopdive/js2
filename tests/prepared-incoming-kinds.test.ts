// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { expect, it } from "vitest";
import { AllocSiteRegistry } from "../src/ir/analysis/alloc-registry.js";
import { IrFunctionBuilder } from "../src/ir/builder.js";
import { forEachInstrDeep, type IrInstr, type IrValueId } from "../src/ir/core/nodes.js";
import { irDynamic, irVal } from "../src/ir/core/types.js";
import { legalizeDynamicValues } from "../src/ir/program/dynamic-value-legalization.js";
import { JS_TAG_IDS } from "../src/ir/runtime/js-tag-domain.js";

const dynamic = irDynamic();
const string = { kind: "string" } as const;
const f64 = irVal({ kind: "f64" });
const i32 = irVal({ kind: "i32" });
const newFunction = (resultType = f64) =>
  new IrFunctionBuilder({ unitId: "ir-unit:incoming-kinds", name: "convert" }, [resultType]);
const number = (b: IrFunctionBuilder, value: number) => b.emitBox(b.emitConst({ kind: "f64", value }, f64), dynamic);

function convert(b: IrFunctionBuilder, value: IrValueId) {
  b.terminate({ kind: "return", values: [b.emitDynToNumber(value)] });
}

function observe(b: IrFunctionBuilder, value: IrValueId) {
  b.terminate({ kind: "return", values: [b.emitDynTypeof(value)] });
}

function legalized(b: IrFunctionBuilder) {
  return legalizeDynamicValues(b.finish(), new AllocSiteRegistry()).blocks.map((block) => {
    const instrs: IrInstr[] = [];
    for (const root of block.instrs) forEachInstrDeep(root, (instr) => instrs.push(instr));
    return instrs;
  });
}

const hasIntrinsic = (instrs: readonly IrInstr[], id: string) =>
  instrs.some((instr) => instr.kind === "intrinsic" && instr.id === id);

it("eliminates redundant type tests after guarded nested value joins", () => {
  const b = newFunction();
  const flag = b.addParam("flag", i32);
  const input = b.addParam("input", dynamic);
  b.openBlock();
  const before = b.emitStringEq(b.emitDynTypeof(input), b.emitStringConst("number"), false);
  const value = b.emitIfElseValue(
    flag,
    () =>
      b.emitIfElseValue(
        before,
        () => input,
        () => number(b, 2),
        dynamic,
      ),
    () => number(b, 3),
    dynamic,
  );
  const after = b.emitStringEq(b.emitDynTypeof(value), b.emitStringConst("number"), false);
  convert(b, value);
  const [instrs] = legalized(b);
  expect(instrs!.filter((i) => i.kind === "intrinsic" && i.id === "js.value.is_number")).toHaveLength(1);
  expect(instrs).toContainEqual(
    expect.objectContaining({ result: after, kind: "const", value: { kind: "bool", value: true } }),
  );
  expect(instrs).toContainEqual(expect.objectContaining({ kind: "intrinsic", id: "js.number.unbox", args: [value] }));
});

it.each([false, true])("accounts for both edges to one join, unknown edge = %s", (unknown) => {
  const b = newFunction(string);
  const flag = b.addParam("flag", i32);
  const input = b.addParam("input", dynamic);
  b.openBlock();
  const target = b.reserveBlockId();
  const numeric = number(b, 1);
  const other = unknown ? input : b.emitDynUndefined();
  b.terminate({
    kind: "br_if",
    condition: flag,
    ifTrue: { target, args: [numeric] },
    ifFalse: { target, args: [other] },
  });
  b.openReservedBlock(target, [dynamic]);
  observe(b, b.blockArg(0));
  const [, instrs] = legalized(b);
  expect(hasIntrinsic(instrs!, "js.value.is_number")).toBe(true);
  expect(hasIntrinsic(instrs!, "js.value.is_boolean")).toBe(unknown);
});

it.each([false, true])("solves loop arguments to a fixed point, unknown backedge = %s", (unknown) => {
  const b = newFunction(string);
  const flag = b.addParam("flag", i32);
  const input = b.addParam("input", dynamic);
  b.openBlock();
  const loop = b.reserveBlockId();
  const backedge = b.reserveBlockId();
  const exit = b.reserveBlockId();
  b.terminate({ kind: "br", branch: { target: loop, args: [number(b, 1)] } });
  b.openReservedBlock(loop, [dynamic]);
  const value = b.blockArg(0);
  b.terminate({
    kind: "br_if",
    condition: flag,
    ifTrue: { target: backedge, args: [value] },
    ifFalse: { target: exit, args: [value] },
  });
  b.openReservedBlock(backedge, [dynamic]);
  b.terminate({ kind: "br", branch: { target: loop, args: [unknown ? input : b.blockArg(0)] } });
  b.openReservedBlock(exit, [dynamic]);
  observe(b, b.blockArg(0));
  const [, , , instrs] = legalized(b);
  expect(hasIntrinsic(instrs!, "js.value.is_number")).toBe(unknown);
});

it.each([false, true])("refines the passed operand on each typeof edge, negate = %s", (negate) => {
  const b = newFunction(string);
  const input = b.addParam("input", dynamic);
  b.openBlock();
  const yes = b.reserveBlockId();
  const no = b.reserveBlockId();
  const condition = b.emitStringEq(b.emitDynTypeof(input), b.emitStringConst("number"), negate);
  b.terminate({
    kind: "br_if",
    condition,
    ifTrue: { target: negate ? no : yes, args: [input] },
    ifFalse: { target: negate ? yes : no, args: [input] },
  });
  b.openReservedBlock(yes, [dynamic]);
  observe(b, b.blockArg(0));
  b.openReservedBlock(no, [dynamic]);
  observe(b, b.blockArg(0));
  const [entry, matching, remaining] = legalized(b);
  expect(hasIntrinsic(entry!, "js.value.is_number")).toBe(true);
  expect(matching).toEqual([expect.objectContaining({ kind: "string.const", value: "number" })]);
  expect(hasIntrinsic(remaining!, "js.value.is_number")).toBe(false);
  expect(hasIntrinsic(remaining!, "js.value.is_boolean")).toBe(true);
});

it.each([false, true])("restricts a null probe to the identical arm value, different operand = %s", (different) => {
  const b = newFunction(string);
  const input = b.addParam("input", dynamic);
  const other = b.addParam("other", dynamic);
  b.openBlock();
  const condition = b.emitTagTest(input, JS_TAG_IDS.Null);
  observe(
    b,
    b.emitIfElseValue(
      condition,
      () => (different ? other : input),
      () => number(b, 1),
      dynamic,
    ),
  );
  const [instrs] = legalized(b);
  expect(hasIntrinsic(instrs!, "js.value.is_boolean")).toBe(different);
});
