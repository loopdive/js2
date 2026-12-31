// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { describe, expect, it } from "vitest";
import { splitDeepTrees, stackifyMovableNestedValues } from "../src/ir/analysis/nested-stackification.js";
import { Place, ValuePlaces } from "../src/ir/analysis/value-places.js";
import { irRuntimeFuncRef } from "../src/ir/core/callable-bindings.js";
import { asValueId, irVal, type IrInstr, type IrType } from "../src/ir/core/nodes.js";
import { readingOf } from "../src/ir/packed/reading.js";
import { functionOf } from "./helpers/forged-schedule.js";

const F64 = irVal({ kind: "f64" });
const EXTERNREF = irVal({ kind: "externref" });
const STRING: IrType = { kind: "string" };
/** The value each case is about, one that takes its place in a chain, and one of another row. */
const [VALUE, NEXT, OTHER, RESULT] = [1, 2, 3, 4];

const value = (id: number | null, type: IrType = F64) => ({
  result: id === null ? null : asValueId(id),
  resultType: id === null ? null : type,
});
const call = (result: number | null, args: readonly number[] = []): IrInstr => ({
  kind: "call",
  target: irRuntimeFuncRef("nestedOwnerControl"),
  args: args.map(asValueId),
  ...value(result),
});
const constant = (result: number): IrInstr => ({
  kind: "const",
  value: { kind: "f64", value: 2 },
  ...value(result),
});
const add = (result: number, lhs: number, rhs: number): IrInstr => ({
  kind: "binary",
  op: "f64.add",
  lhs: asValueId(lhs),
  rhs: asValueId(rhs),
  ...value(result),
});
const slotRead = (result: number, slotIndex: number, type = STRING): IrInstr => ({
  kind: "slot.read",
  slotIndex,
  ...value(result, type),
});
const slotWrite = (slotIndex: number, written: number): IrInstr => ({
  kind: "slot.write",
  slotIndex,
  value: asValueId(written),
  ...value(null),
});
const nested = (...body: IrInstr[]): IrInstr => ({ kind: "labeled.block", label: 0, body, ...value(null) });

function placesOf(instrs: readonly IrInstr[]): ValuePlaces {
  return new ValuePlaces(readingOf(functionOf(instrs)), "nested");
}
/** Where `VALUE` is computed, before and after the step. */
function stackified(...instrs: IrInstr[]): readonly [number, number] {
  const places = placesOf(instrs);
  const before = places.place[VALUE]!;
  stackifyMovableNestedValues(places);
  return [before, places.place[VALUE]!];
}
const MOVED = [Place.stored, Place.atUse];
const STAYS_STORED = [Place.stored, Place.stored];

describe("nested stackification", () => {
  it("moves an effectful value to its use, also across pure work", () => {
    expect(stackified(nested(call(VALUE), slotWrite(5, VALUE)))).toEqual(MOVED);
    expect(stackified(nested(call(VALUE), constant(OTHER), slotWrite(5, VALUE)))).toEqual(MOVED);
  });

  it("leaves the top level of a block to the schedule", () => {
    expect(stackified(call(VALUE), slotWrite(5, VALUE))).toEqual([Place.atUse, Place.atUse]);
  });

  it.each<[string, IrInstr[]]>([
    ["a use in another region", [call(VALUE), nested(slotWrite(5, VALUE))]],
    ["several uses", [call(VALUE), slotWrite(5, VALUE), slotWrite(6, VALUE)]],
    ["another call in between", [call(VALUE), call(null), slotWrite(5, VALUE)]],
    ["a use as the closure of a call, which reads it twice", [call(VALUE), closureCall(VALUE)]],
  ])("keeps a value stored for %s", (_label, body) => {
    expect(stackified(nested(...body))).toEqual(STAYS_STORED);
  });

  it("leaves a pure value where it already is", () => {
    expect(stackified(nested(constant(OTHER), add(VALUE, OTHER, OTHER), slotWrite(5, VALUE)))).toEqual([
      Place.atUse,
      Place.atUse,
    ]);
  });

  it("stores a value of a buffer that its block reads, unless it is pure", () => {
    expect(stackified(nested(call(VALUE)), slotWrite(5, VALUE))).toEqual(STAYS_STORED);
    expect(stackified(nested(add(VALUE, OTHER, OTHER)), slotWrite(5, VALUE))).toEqual([Place.atUse, Place.atUse]);
  });

  it("follows pure values with one use to a row that runs in place", () => {
    const chain = [call(VALUE), constant(OTHER), add(NEXT, VALUE, OTHER)];
    expect(stackified(nested(...chain, slotWrite(5, NEXT)))).toEqual(MOVED);
    expect(stackified(nested(...chain, call(null), slotWrite(5, NEXT)))).toEqual(STAYS_STORED);
  });

  it("moves string slot reads together, but not across a write of the slot or a call", () => {
    const uses = call(null, [VALUE, NEXT]);
    expect(stackified(nested(slotRead(VALUE, 0), slotRead(NEXT, 1), uses))).toEqual(MOVED);
    expect(stackified(nested(slotRead(VALUE, 0), slotWrite(0, OTHER), slotWrite(5, VALUE)))).toEqual(STAYS_STORED);
    expect(stackified(nested(slotRead(VALUE, 0), call(null), slotWrite(5, VALUE)))).toEqual(STAYS_STORED);
    expect(stackified(nested(slotRead(VALUE, 0, F64), slotRead(NEXT, 1, F64), uses))).toEqual(STAYS_STORED);
  });

  it.each([
    [STRING, MOVED],
    [F64, STAYS_STORED],
  ])("moves only a string slot read through a pure chain to the end of an arm (%o)", (type, expected) => {
    const branch: IrInstr = {
      kind: "if",
      cond: asValueId(0),
      then: [
        slotRead(VALUE, 0, type),
        { kind: "coerce.to_externref", value: asValueId(VALUE), ...value(NEXT, EXTERNREF) },
      ],
      thenValue: asValueId(NEXT),
      else: [constant(OTHER)],
      elseValue: asValueId(OTHER),
      ...value(RESULT, EXTERNREF),
    };
    expect(stackified(branch, call(null, [RESULT]))).toEqual(expected);
  });

  it.each([
    ["an effectful", call(VALUE)],
    ["a pure", add(VALUE, OTHER, OTHER)],
  ])("keeps %s value stored that a loop reads as its condition and in the same buffer", (_label, defined) => {
    const loop: IrInstr = {
      kind: "while.loop",
      label: 0,
      cond: [defined, slotWrite(5, VALUE)],
      condValue: asValueId(VALUE),
      body: [],
      ...value(null),
    };
    expect(stackified(loop)).toEqual(STAYS_STORED);
  });
});

describe("splitting deep trees", () => {
  it("stores one value of every 500 in a long row", () => {
    const row = Array.from({ length: 1200 }, (_, index) => (index === 0 ? constant(1) : add(index + 1, index, index)));
    const places = placesOf([...row, slotWrite(0, 1200)]);
    splitDeepTrees(places);
    expect([...places.place.keys()].filter((id) => places.place[id] === Place.stored)).toEqual([500, 1000]);
  });
});

function closureCall(callee: number): IrInstr {
  return {
    kind: "closure.call",
    callee: asValueId(callee),
    args: [],
    signature: { params: [], returnType: null },
    ...value(null),
  };
}
