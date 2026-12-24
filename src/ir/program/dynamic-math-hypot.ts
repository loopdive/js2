// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9126) §21.3.2.18 Math.hypot: every argument's ToNumber in order, then the square root of the sum of their squares.
 * The answer is implementation-approximated. The steps are V8's, so its answers are too: the magnitudes are divided by
 * the largest one, so that no square overflows or underflows, and Kahan's compensation is kept as their squares are
 * added.
 */
import type { IrBinop, IrInstr, IrValueId } from "../core/nodes.js";
import type { BuiltinCall } from "./builtin-method-algorithms.js";
import { appendAt, emptyArray } from "./dynamic-array-like.js";
import { INDEX, callArguments, indexLoop, readSlot, writeSlot } from "./dynamic-index-loop.js";
import { getIndex } from "./dynamic-index-operations.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, F64, numberConst, statementIf } from "./dynamic-value-types.js";

type Arithmetic = Extract<IrBinop, "f64.add" | "f64.sub" | "f64.mul" | "f64.div">;

const arithmetic = (op: Arithmetic, lhs: IrValueId, rhs: IrValueId, result: IrValueId): IrInstr => ({
  kind: "binary",
  op,
  lhs,
  rhs,
  result,
  resultType: F64,
});

export function mathHypot(b: ObjectStaticBuilders, call: BuiltinCall, result: IrValueId): IrInstr[] {
  const { instr } = call;
  const [count, zero, one, largest, infinity, infinite, answer] = Array.from({ length: 7 }, b.fresh);
  const [magnitudes, isZero] = [b.fresh(), b.fresh()];
  const next = b.slot("hypot argument", INDEX);
  const maximum = b.slot("hypot maximum", INDEX);
  const passed = callArguments(b, "hypot arguments", call, count);
  // A NaN is no maximum: it makes the sum NaN, unless an Infinity decides the answer.
  const collect = (argument: IrValueId): IrInstr[] => {
    const [number, magnitude, previous, greater, boxed] = Array.from({ length: 5 }, b.fresh);
    return [
      ...b.toNumber(instr, argument, number),
      b.intrinsic(instr, "math.abs", [number], magnitude),
      readSlot(maximum, previous),
      { kind: "binary", op: "f64.gt", lhs: magnitude, rhs: previous, result: greater, resultType: BOOLEAN },
      statementIf(greater, [writeSlot(maximum, magnitude)]),
      b.intrinsic(instr, "js.number.box", [magnitude], boxed),
      ...appendAt(b, next, magnitudes, boxed),
    ];
  };
  return [
    passed.count,
    numberConst(0, zero),
    numberConst(1, one),
    writeSlot(maximum, zero),
    ...emptyArray(b, magnitudes, next),
    ...passed.each(collect),
    // Zeros and NaN are left to divide by one.
    readSlot(maximum, largest),
    { kind: "binary", op: "f64.eq", lhs: largest, rhs: zero, result: isZero, resultType: BOOLEAN },
    statementIf(isZero, [writeSlot(maximum, one)]),
    numberConst(Infinity, infinity),
    { kind: "binary", op: "f64.eq", lhs: largest, rhs: infinity, result: infinite, resultType: BOOLEAN },
    b.branch(
      infinite,
      (r) => [numberConst(Infinity, r)],
      (r) => scaledRoot(b, instr, { magnitudes, count, maximum }, r),
      answer,
      F64,
    ),
    b.intrinsic(instr, "js.number.box", [answer], result),
  ];
}

/** `sqrt(Σ (m / maximum)²) * maximum` over the `count` Numbers of the array `magnitudes`. */
function scaledRoot(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  { magnitudes, count, maximum }: { magnitudes: IrValueId; count: IrValueId; maximum: number },
  result: IrValueId,
): IrInstr[] {
  const sum = b.slot("hypot sum", INDEX);
  const compensation = b.slot("hypot compensation", INDEX);
  const [zero, scale, total, root] = Array.from({ length: 4 }, b.fresh);
  const add = (index: IrValueId): IrInstr[] => {
    const [element, magnitude, ratio, square, lost, summand] = Array.from({ length: 6 }, b.fresh);
    const [previous, preliminary, gained, nextLost] = Array.from({ length: 4 }, b.fresh);
    return [
      ...getIndex(b, magnitudes, index, element),
      b.intrinsic(instr, "js.number.unbox", [element], magnitude),
      arithmetic("f64.div", magnitude, scale, ratio),
      arithmetic("f64.mul", ratio, ratio, square),
      readSlot(compensation, lost),
      arithmetic("f64.sub", square, lost, summand),
      readSlot(sum, previous),
      arithmetic("f64.add", previous, summand, preliminary),
      arithmetic("f64.sub", preliminary, previous, gained),
      arithmetic("f64.sub", gained, summand, nextLost),
      writeSlot(compensation, nextLost),
      writeSlot(sum, preliminary),
    ];
  };
  return [
    numberConst(0, zero),
    writeSlot(sum, zero),
    writeSlot(compensation, zero),
    readSlot(maximum, scale),
    ...indexLoop(b, "hypot magnitude", zero, count, add),
    readSlot(sum, total),
    b.intrinsic(instr, "math.sqrt", [total], root),
    arithmetic("f64.mul", root, scale, result),
  ];
}
