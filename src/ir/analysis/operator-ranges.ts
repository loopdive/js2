// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which integers an instruction answers, by what its operands can be (#8891). `undefined` is an operand or an answer
 * that may be no integer: a fraction, NaN or `-0`.
 */
import { numberComparisonOf, type NumberRelation } from "../../shared/contracts/number-comparisons.js";
import type { IrBinop, IrInstrBinary, IrUnop } from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { I32_MAX, I32_MIN } from "./counter-bounds.js";
import {
  addRanges,
  int32Range,
  keepingNaN,
  multiplyRanges,
  rangeBetween,
  safeRange,
  subtractRanges,
  withoutNaN,
  type IntegerRange,
  type NumberRange,
} from "./integer-range.js";

export const INT32: IntegerRange = { min: I32_MIN, max: I32_MAX };
const UINT32: IntegerRange = { min: 0, max: 2 ** 32 - 1 };
const TRUTH: IntegerRange = { min: 0, max: 1 };

type Range = IntegerRange | undefined;

/** `&&` of two truth values. */
function bothHold(left: IntegerRange, right: IntegerRange): Range {
  const areTruths = [left, right].every(({ min, max }) => min >= 0 && max <= 1);
  return areTruths ? { min: Math.min(left.min, right.min), max: Math.min(left.max, right.max) } : undefined;
}

/**
 * The integer that `rounding` makes of a quotient. The f64 division has rounded it already, but where both operands are
 * safe integers, a quotient beside an integer never becomes that integer. `f64.trunc` makes `-0` of one between -1 and 0,
 * which counts as an integer only where `areZerosAlike`.
 */
export function quotientRange(
  rounding: "f64.floor" | "f64.trunc",
  left: Range,
  right: Range,
  areZerosAlike: boolean,
): Range {
  if (!safeRange(left) || !safeRange(right) || right!.min <= 0) return undefined;
  if (rounding === "f64.trunc" && left!.min < 0 && !areZerosAlike) return undefined;
  const round = rounding === "f64.trunc" ? Math.trunc : Math.floor;
  const { min, max } = left!;
  return rangeBetween(
    round(min / (min < 0 ? right!.min : right!.max)),
    round(max / (max < 0 ? right!.max : right!.min)),
  );
}

/** The remainder stays below the divisor, and has the sign of the dividend. */
function remainderRange(left: IntegerRange, right: IntegerRange): Range {
  if (right.min <= 0) return undefined;
  const last = right.max - 1;
  return rangeBetween(Math.max(Math.min(left.min, 0), -last), Math.min(Math.max(left.max, 0), last));
}

/** The result of a step or a sum in f64 or i32: an i32 one past int32 wraps, and has no range here. */
const ARITHMETIC: ReadonlyMap<IrBinop, (left: IntegerRange, right: IntegerRange) => Range> = new Map([
  ["f64.add", addRanges],
  ["f64.sub", subtractRanges],
  ["f64.mul", multiplyRanges],
  ["i32.add", (left, right) => int32Range(addRanges(left, right))],
  ["i32.sub", (left, right) => int32Range(subtractRanges(left, right))],
  ["i32.mul", (left, right) => int32Range(multiplyRanges(left, right))],
  ["i32.and", bothHold],
  ["i32.div_s", (left, right) => quotientRange("f64.trunc", left, right, true)],
  ["i32.rem_s", remainderRange],
  ["i64.rem_s", remainderRange],
]);

const canBeZero = ({ min, max }: NumberRange): boolean => min <= 0 && max >= 0;

/** Zero times a negative number is `-0`. A sum or a difference of integers never is. */
function canBeNegativeZero(left: NumberRange, right: NumberRange): boolean {
  return (canBeZero(left) && right.min < 0) || (canBeZero(right) && left.min < 0);
}

/** An operator that reads the low 32 bits of its operands answers an int32 whatever they are, `>>>` a uint32. */
const BITWISE: ReadonlyMap<IrBinop, (left: Range, right: Range) => IntegerRange> = new Map([
  [
    "js.bitand",
    (left, right) => {
      const bounds = [left, right].flatMap((range) => (isNatural(range) ? range.max : []));
      return bounds.length ? { min: 0, max: Math.min(...bounds) } : INT32;
    },
  ],
  ["js.bitor", withoutNewBits],
  ["js.bitxor", withoutNewBits],
  ["js.imul", (left, right) => (left && right && int32Range(multiplyRanges(left, right))) || INT32],
  [
    "js.shl",
    (left, right) => {
      const by = shiftCount(right);
      const factor = by === undefined ? undefined : 2 ** by;
      return (left && factor && int32Range(multiplyRanges(left, { min: factor, max: factor }))) || INT32;
    },
  ],
  [
    "js.shr_s",
    (left, right) => {
      const { min, max } = int32Range(left) ?? INT32;
      const by = shiftCount(right);
      return by === undefined ? { min: Math.min(min, 0), max: Math.max(max, 0) } : { min: min >> by, max: max >> by };
    },
  ],
  [
    "js.shr_u",
    (left, right) => {
      const { min, max } = isNatural(left) ? left : UINT32;
      const by = shiftCount(right);
      return by === undefined ? { min: 0, max } : { min: min >>> by, max: max >>> by };
    },
  ],
]);

/** The range of a bitwise operator, whose operands have one where it is known. Other operators have none here. */
export const bitwiseRange = (op: IrBinop | null, left: Range, right: Range): Range =>
  op ? BITWISE.get(op)?.(left, right) : undefined;

function isNatural(range: Range): range is IntegerRange {
  return int32Range(range) !== undefined && range!.min >= 0;
}

/** Of two numbers without a sign, no bit above the highest one of either is set. `x | 0` is how a program says `ToInt32`. */
function withoutNewBits(left: Range, right: Range): IntegerRange {
  if (right?.min === 0 && right.max === 0) return int32Range(left) ?? INT32;
  if (!isNatural(left) || !isNatural(right)) return INT32;
  return { min: 0, max: 2 ** (32 - Math.clz32(Math.max(left.max, right.max))) - 1 };
}

function shiftCount(range: Range): number | undefined {
  return range && range.min === range.max ? range.min & 31 : undefined;
}

/** Whether the relation holds for every two numbers of the ranges, or `undefined` where it does for some only. */
function decided(relation: NumberRelation, left: IntegerRange, right: IntegerRange): boolean | undefined {
  switch (relation) {
    case "lt":
      return left.max < right.min ? true : left.min >= right.max ? false : undefined;
    case "eq":
      if (left.max < right.min || right.max < left.min) return false;
      return left.min === left.max && right.min === right.max ? true : undefined;
    case "gt":
      return decided("lt", right, left);
    case "ge":
      return negated(decided("lt", left, right));
    case "le":
      return negated(decided("lt", right, left));
    case "ne":
      return negated(decided("eq", left, right));
  }
}

const negated = (answer: boolean | undefined): boolean | undefined => (answer === undefined ? undefined : !answer);

export const HOLDS: IntegerRange = { min: 1, max: 1 };
const ZERO: IntegerRange = { min: 0, max: 0 };

function comparisonRange(op: IrBinop, left: Range, right: Range): Range {
  const comparison = numberComparisonOf(op);
  if (!comparison) return undefined;
  const isReadAsIs = left && right && (comparison.operands !== "uint32" || (isNatural(left) && isNatural(right)));
  const answer = isReadAsIs ? decided(comparison.relation, left, right) : undefined;
  if (answer === undefined) return TRUTH;
  return answer ? HOLDS : ZERO;
}

export function binaryRange(
  { op, resultType }: IrInstrBinary,
  left: NumberRange | undefined,
  right: NumberRange | undefined,
  areZerosAlike: boolean,
): NumberRange | undefined {
  const truth = comparisonRange(op, withoutNaN(left), withoutNaN(right));
  if (truth) return truth;
  const bits = bitwiseRange(op, withoutNaN(left), withoutNaN(right));
  // An i32 that holds a uint32 past int32 is a negative number.
  if (bits) return asVal(resultType!)?.kind === "i32" ? (int32Range(bits) ?? INT32) : bits;
  // The sign of NaN is not known.
  if (op === "f64.copysign") return withoutNaN(left)?.min! >= 0 && withoutNaN(right)?.min! >= 0 ? left : undefined;
  const arithmetic = ARITHMETIC.get(op);
  if (!left || !right || !arithmetic) return undefined;
  if (op === "f64.mul" && !areZerosAlike && canBeNegativeZero(left, right)) return undefined;
  return keepingNaN([left, right], arithmetic);
}

/** `Math.min` and `Math.max`. */
const EXTREMA: ReadonlyMap<string, (left: number, right: number) => number> = new Map([
  ["math.min", Math.min],
  ["math.max", Math.max],
]);

export function intrinsicRange(id: string, operands: readonly Range[]): Range {
  const extreme = EXTREMA.get(id);
  if (!extreme) return undefined;
  return operands.reduce(
    (all, range) => all && range && { min: extreme(all.min, range.min), max: extreme(all.max, range.max) },
  );
}

const saturated = (value: number): number => Math.min(Math.max(value, I32_MIN), I32_MAX);

export function unaryRange(
  op: IrUnop,
  number: NumberRange | undefined,
  areZerosAlike: boolean,
): NumberRange | undefined {
  const operand = withoutNaN(number);
  switch (op) {
    case "i32.eqz":
      return comparisonRange("i32.eq", operand, ZERO);
    case "f64.convert_i32_s":
      return operand ?? INT32;
    case "i32.trunc_sat_f64_s":
      return operand ? { min: saturated(operand.min), max: saturated(operand.max) } : INT32;
    case "i64.trunc_f64_s":
    case "f64.convert_i64_s":
      return operand;
    case "i32.wrap_i64":
      return int32Range(operand) ?? INT32;
    case "f64.floor":
    case "f64.ceil":
    case "f64.trunc":
      return number;
    case "f64.neg":
      if (!number || (!areZerosAlike && canBeZero(number))) return undefined;
      return keepingNaN([number], ({ min, max }) => rangeBetween(-max, -min));
    case "f64.abs": {
      if (!operand || operand.min >= 0) return operand;
      const { min, max } = operand;
      return { min: Math.max(-max, 0), max: Math.max(-min, max) };
    }
    default:
      return undefined;
  }
}
