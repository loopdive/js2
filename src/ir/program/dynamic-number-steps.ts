// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The integer steps on a Number that the Array.prototype algorithms and CreateListFromArrayLike
 * (`dynamic-function-methods.ts`) share: the truncation of a converted value, its clamp at 0 and a relative index.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { rangeError, type RealmErrorMessage } from "./dynamic-realm-calls.js";
import { BOOLEAN, CARRIER, F64, booleanOf, numberConst, statementIf } from "./dynamic-value-types.js";

/** max(0, `value`) into `result` (NaN gives 0). */
export function nonNegative(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch">,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [zero, positive] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    { kind: "binary", op: "f64.gt", lhs: value, rhs: zero, result: positive, resultType: BOOLEAN },
    b.branch(
      positive,
      // `value + 0` is `value` itself for a positive value: the arm's own copy of it.
      (r) => [{ kind: "binary", op: "f64.add", lhs: value, rhs: zero, result: r, resultType: F64 }],
      (r) => [numberConst(0, r)],
      result,
      F64,
    ),
  ];
}

/** ToIndex (§7.1.22) with the caller's diagnostic, without requiring the buffer family for BigInt widths. */
export function checkedIndex(
  b: ObjectStaticBuilders,
  instr: IrInstr,
  value: IrValueId | undefined,
  result: IrValueId,
  message: RealmErrorMessage,
): IrInstr[] {
  if (value === undefined) return [numberConst(0, result)];
  const [whole, zero, max, below, above, outside] = Array.from({ length: 6 }, b.fresh);
  return [
    ...truncatedNumber(b, instr, value, whole),
    numberConst(0, zero),
    numberConst(Number.MAX_SAFE_INTEGER, max),
    booleanOf("f64.lt", whole, zero, below),
    booleanOf("f64.lt", max, whole, above),
    booleanOf("i32.or", below, above, outside),
    statementIf(outside, rangeError({ ...b, carrier: CARRIER }, message)),
    ...nonNegative(b, whole, result),
  ];
}

/** ToLength(`value`) (§7.1.20) into the Number `result`: an integer from 0 to 2^53 - 1. */
export function lengthNumber(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "toNumber" | "intrinsic">,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [truncated, positive, limit] = Array.from({ length: 3 }, b.fresh);
  return [
    ...truncatedNumber(b, instr, value, truncated),
    ...nonNegative(b, truncated, positive),
    numberConst(Number.MAX_SAFE_INTEGER, limit),
    b.intrinsic(instr, "math.min", [positive, limit], result),
  ];
}

/** ToInt32 (§7.1.6) of the Number `value` into the Number `result`. */
export function int32(b: Pick<ObjectStaticBuilders, "fresh">, value: IrValueId, result: IrValueId): IrInstr[] {
  const zero = b.fresh();
  return [numberConst(0, zero), { kind: "binary", op: "js.bitor", lhs: value, rhs: zero, result, resultType: F64 }];
}

/**
 * (#8431) ToUint32 (§7.1.7) of the Number `value` into the Number `result`, NaN where the value is NaN or infinite: its
 * caller compares with it alone, and NaN is above no count, as 0 is not.
 */
export function uint32(b: Pick<ObjectStaticBuilders, "fresh">, value: IrValueId, result: IrValueId): IrInstr[] {
  const [whole, modulus, quotient, turns, wrapped] = Array.from({ length: 5 }, b.fresh);
  return [
    { kind: "unary", op: "f64.trunc", rand: value, result: whole, resultType: F64 },
    numberConst(2 ** 32, modulus),
    { kind: "binary", op: "f64.div", lhs: whole, rhs: modulus, result: quotient, resultType: F64 },
    { kind: "unary", op: "f64.floor", rand: quotient, result: turns, resultType: F64 },
    { kind: "binary", op: "f64.mul", lhs: turns, rhs: modulus, result: wrapped, resultType: F64 },
    { kind: "binary", op: "f64.sub", lhs: whole, rhs: wrapped, result, resultType: F64 },
  ];
}

/**
 * ToNumber(`value`) truncated toward zero, into `result`. It is not ToIntegerOrInfinity (§7.1.5): NaN stays NaN and
 * -0 stays -0. A caller that clamps the result next ({@link nonNegative}, or {@link relativeIndex}) or compares it with
 * positive integers needs neither changed; {@link integerOrInfinity} changes both.
 */
export function truncatedNumber(
  b: Pick<ObjectStaticBuilders, "fresh" | "toNumber">,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const converted = b.fresh();
  return [
    ...b.toNumber(instr, value, converted),
    { kind: "unary", op: "f64.trunc", rand: converted, result, resultType: F64 },
  ];
}

/** ToIntegerOrInfinity(`value`) into `result` (§7.1.5): NaN and -0 are 0. */
export function integerOrInfinity(
  b: Pick<ObjectStaticBuilders, "fresh" | "toNumber">,
  instr: IrInstr,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [whole, isNumber, zero, unsigned] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  return [
    ...truncatedNumber(b, instr, value, whole),
    { kind: "binary", op: "f64.eq", lhs: whole, rhs: whole, result: isNumber, resultType: BOOLEAN },
    numberConst(0, zero),
    // -0 + 0 is 0.
    { kind: "binary", op: "f64.add", lhs: whole, rhs: zero, result: unsigned, resultType: F64 },
    { kind: "select", condition: isNumber, whenTrue: unsigned, whenFalse: zero, result, resultType: F64 },
  ];
}

/**
 * (#8512) The relative position of `value` into `result` (e.g. §23.1.3.1 steps 3-5): ToIntegerOrInfinity of it, counted
 * from `length` where it is negative, with no clamp; 0 for an absent `value`.
 */
export function relativePosition(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "toNumber" | "intrinsic">,
  instr: IrInstr,
  value: IrValueId | undefined,
  length: IrValueId,
  result: IrValueId,
): IrInstr[] {
  if (value === undefined) return [numberConst(0, result)];
  const whole = b.fresh();
  return [
    ...truncatedNumber(b, instr, value, whole),
    ...bySign(
      b,
      whole,
      (r) => [{ kind: "binary", op: "f64.add", lhs: length, rhs: whole, result: r, resultType: F64 }],
      (r) => nonNegative(b, whole, r),
      result,
    ),
  ];
}

/** Whether the position `index` lies within `length` elements, into the Boolean `within`. */
export function withinLength(
  b: Pick<ObjectStaticBuilders, "fresh">,
  index: IrValueId,
  length: IrValueId,
  within: IrValueId,
): IrInstr[] {
  const [zero, fromStart, beforeEnd] = [b.fresh(), b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    booleanOf("f64.le", zero, index, fromStart),
    booleanOf("f64.lt", index, length, beforeEnd),
    booleanOf("i32.and", fromStart, beforeEnd, within),
  ];
}

/** `negative` where the Number `value` is below 0, else `otherwise` (NaN included), into the Number `result`. */
function bySign(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch">,
  value: IrValueId,
  negative: (result: IrValueId) => IrInstr[],
  otherwise: (result: IrValueId) => IrInstr[],
  result: IrValueId,
): IrInstr[] {
  const [zero, below] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    { kind: "binary", op: "f64.lt", lhs: value, rhs: zero, result: below, resultType: BOOLEAN },
    b.branch(below, negative, otherwise, result, F64),
  ];
}

/**
 * The relative index of `value` into `result` (e.g. §23.1.3.28 steps 4-5): ToIntegerOrInfinity of it, counted from
 * `length` where it is negative, clamped to `[0, length]`; 0 for an absent `value`, as for `undefined`.
 * String.prototype's positions take the same step on i32 (`relative` in `string-positions.ts`): a string's length fits
 * an i32 and its positions are already integers there, while an array-like's length is a Number up to 2^53 - 1.
 */
export function relativeIndex(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "toNumber" | "intrinsic">,
  instr: IrInstr,
  value: IrValueId | undefined,
  length: IrValueId,
  result: IrValueId,
): IrInstr[] {
  if (value === undefined) return [numberConst(0, result)];
  const whole = b.fresh();
  // At least 0 either way (NaN and -0 included); a whole value past `length` is `length`.
  const within = (moved: (into: IrValueId) => IrInstr) => (r: IrValueId) => {
    const at = b.fresh();
    return [moved(at), ...nonNegative(b, at, r)];
  };
  const fromEnd = within((at) => ({
    kind: "binary",
    op: "f64.add",
    lhs: length,
    rhs: whole,
    result: at,
    resultType: F64,
  }));
  const fromStart = within((at) => b.intrinsic(instr, "math.min", [whole, length], at));
  return [...truncatedNumber(b, instr, value, whole), ...bySign(b, whole, fromEnd, fromStart, result)];
}

/**
 * The relative end of `value` (e.g. §23.1.3.28 step 5): `length` where it is absent or `undefined`, else its
 * {@link relativeIndex}, whose ToNumber of `undefined` calls nothing.
 */
export function relativeEnd(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "toNumber" | "intrinsic" | "holds">,
  instr: IrInstr,
  value: IrValueId | undefined,
  length: IrValueId,
): { readonly instrs: IrInstr[]; readonly end: IrValueId } {
  if (value === undefined) return { instrs: [], end: length };
  const [index, end] = [b.fresh(), b.fresh()];
  const missing = b.holds(instr, value, ["undefined"]);
  return {
    instrs: [
      ...relativeIndex(b, instr, value, length, index),
      ...missing.instrs,
      { kind: "select", condition: missing.cond, whenTrue: length, whenFalse: index, result: end, resultType: F64 },
    ],
    end,
  };
}

/**
 * (#8098) The range a start and an end select of `length` elements (slice, subarray): the {@link relativeIndex} of
 * `start` (`from`), the {@link relativeEnd} of `end` (`to`) and their distance, at least 0 (`count`).
 */
export function relativeRange(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "toNumber" | "intrinsic" | "holds">,
  instr: IrInstr,
  start: IrValueId | undefined,
  end: IrValueId | undefined,
  length: IrValueId,
) {
  const [from, distance, count] = [b.fresh(), b.fresh(), b.fresh()];
  const to = relativeEnd(b, instr, end, length);
  return {
    from,
    to: to.end,
    count,
    instrs: [
      ...relativeIndex(b, instr, start, length, from),
      ...to.instrs,
      { kind: "binary", op: "f64.sub", lhs: to.end, rhs: from, result: distance, resultType: F64 },
      ...nonNegative(b, distance, count),
    ] satisfies IrInstr[],
  };
}

/**
 * (#8581) The move of a copyWithin over `length` elements: the {@link relativeIndex} of `target` (`to`), and of the
 * {@link relativeRange} of `start` and `end` as many elements as fit behind it (`count`, from `from` up to `last`).
 */
export function relativeMove(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch" | "toNumber" | "intrinsic" | "holds">,
  instr: IrInstr,
  [target, start, end]: readonly IrValueId[],
  length: IrValueId,
) {
  const [to, room, count, last] = [b.fresh(), b.fresh(), b.fresh(), b.fresh()];
  const range = relativeRange(b, instr, start, end, length);
  return {
    to,
    from: range.from,
    count,
    last,
    instrs: [
      ...relativeIndex(b, instr, target, length, to),
      ...range.instrs,
      { kind: "binary", op: "f64.sub", lhs: length, rhs: to, result: room, resultType: F64 },
      b.intrinsic(instr, "math.min", [range.count, room], count),
      { kind: "binary", op: "f64.add", lhs: range.from, rhs: count, result: last, resultType: F64 },
    ] satisfies IrInstr[],
  };
}
