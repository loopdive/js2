// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// #9820 — an analysis answers once for each function, and a function without f64 has nothing to widen.
import { afterEach, describe, expect, it } from "vitest";
import { rememberedByFunction } from "../src/ir/analysis/function-answers.js";
import { mayHoldWideValues } from "../src/ir/analysis/wide-values.js";
import { asValueId, type IrFunction, type IrInstr } from "../src/ir/core/nodes.js";
import { preparedValidationEnabled, setPreparedValidation } from "../src/shared/contracts/prepared-validation.js";
import { bin, BOOL, F64, fn, ifStmt, num, read, write } from "./helpers/slot-ir.js";

const counting = () => {
  let asked = 0;
  return {
    sizeOf: rememberedByFunction(({ blocks }) => blocks[0]!.instrs.length),
    next: rememberedByFunction(() => ++asked),
  };
};

describe("#9820 answers remembered by function", () => {
  const validation = preparedValidationEnabled();
  afterEach(() => setPreparedValidation(validation));

  it.each([true, false])("works out an answer once, and again for a changed function (checks: %s)", (checks) => {
    setPreparedValidation(checks);
    const { sizeOf, next } = counting();
    const before = fn([num(1, 1)]);
    const after: IrFunction = { ...before, blocks: [{ ...before.blocks[0]!, instrs: [num(1, 1), num(2, 2)] }] };
    expect([sizeOf(before), sizeOf(after), sizeOf(before)]).toEqual([1, 2, 1]);
    expect([next(before), next(before), next(after), next(before)]).toEqual([1, 1, 2, 1]);
  });

  it("remembers that there is no answer", () => {
    let asked = 0;
    const none = rememberedByFunction(() => void asked++);
    const one = fn([]);
    expect([none(one), none(one), asked]).toEqual([undefined, undefined, 1]);
  });

  it.each<[string, (body: IrInstr[]) => void]>([
    ["another instruction", (body) => void body.push(num(3, 2))],
    ["another order", (body) => void body.reverse()],
  ])("refuses a function that got %s in place", (_, change) => {
    setPreparedValidation(true);
    const { sizeOf } = counting();
    const one = fn([num(1, 1), read(2)]);
    sizeOf(one);
    change(one.blocks[0]!.instrs as IrInstr[]);
    expect(() => sizeOf(one)).toThrow("changed in place");
  });
});

describe("#9820 functions that may hold an i64", () => {
  it("keeps all arithmetic feeding a returned number as f64, but checks other uses", () => {
    const body = fn([num(1, 1), bin(2, "f64.add", 1, 90), bin(3, "f64.sub", 2, 1)], 0);
    const returns = (value: number): IrFunction => ({
      ...body,
      resultTypes: [F64],
      blocks: [{ ...body.blocks[0]!, terminator: { kind: "return", values: [asValueId(value)] } }],
    });
    expect(mayHoldWideValues(returns(3))).toBe(false);
    expect(mayHoldWideValues(returns(2))).toBe(true);
  });

  const unary = (op: string): IrInstr =>
    ({ kind: "unary", op, rand: asValueId(90), result: asValueId(5), resultType: F64 }) as IrInstr;
  const select = (resultType: IrInstr["resultType"]): IrInstr =>
    ({ kind: "select", condition: 1, whenTrue: 2, whenFalse: 3, result: asValueId(4), resultType }) as IrInstr;

  const branch = { ...ifStmt(1, []), kind: "if", thenValue: 2, elseValue: 3, result: 4, resultType: F64 } as IrInstr;

  it.each<[string, IrInstr[], number, boolean]>([
    ["a comparison of constants", [num(1, 1), bin(2, "f64.lt", 1, 90)], 0, false],
    ["a choice between two i32", [select(BOOL)], 0, false],
    ["a sum", [num(1, 1), bin(2, "f64.add", 1, 90)], 0, true],
    ["a sum in an arm", [num(1, 1), ifStmt(1, [bin(2, "f64.add", 1, 90)])], 0, true],
    ["a branch between two numbers", [branch], 0, true],
    ["a choice between two numbers", [select(F64)], 0, true],
    ["a rounding", [unary("f64.floor")], 0, true],
    ["a conversion to i64", [unary("i64.trunc_f64_s")], 0, true],
    ["a variable", [write(90), read(1)], 1, true],
  ])("%s", (_, instrs, slots, expected) => {
    expect(mayHoldWideValues(fn(instrs, slots))).toBe(expected);
  });
});
