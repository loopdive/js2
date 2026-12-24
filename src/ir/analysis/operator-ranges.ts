// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * Which integers an instruction answers, by what its operands can be (#8891). `undefined` is an operand or an answer
 * that may be no integer: a fraction, NaN, an infinity, `-0`, or a number past the safe integers.
 */
import type { IrInstrBinary, IrUnop } from "../core/nodes.js";
import { asVal } from "../core/types.js";
import { I32_MAX, I32_MIN } from "./counter-bounds.js";
import { addRanges, int32Range, multiplyRanges, subtractRanges, type IntegerRange } from "./integer-range.js";

export const INT32: IntegerRange = { min: I32_MIN, max: I32_MAX };
const UINT32: IntegerRange = { min: 0, max: 2 ** 32 - 1 };
const TRUTH: IntegerRange = { min: 0, max: 1 };

type Range = IntegerRange | undefined;

/** The result of a step or a sum in f64 or i32: an i32 one past int32 wraps, and has no range here. */
export const ARITHMETIC: ReadonlyMap<string, (left: IntegerRange, right: IntegerRange) => Range> = new Map([
  ["f64.add", addRanges],
  ["f64.sub", subtractRanges],
  ["f64.mul", (left, right) => (canBeNegativeZero(left, right) ? undefined : multiplyRanges(left, right))],
  ["i32.add", (left, right) => int32Range(addRanges(left, right))],
  ["i32.sub", (left, right) => int32Range(subtractRanges(left, right))],
  ["i32.mul", (left, right) => int32Range(multiplyRanges(left, right))],
]);

/** Zero times a negative number is `-0`. A sum or a difference of integers never is. */
function canBeNegativeZero(left: IntegerRange, right: IntegerRange): boolean {
  const canBeZero = ({ min, max }: IntegerRange): boolean => min <= 0 && max >= 0;
  return (canBeZero(left) && right.min < 0) || (canBeZero(right) && left.min < 0);
}

/** An operator that reads the low 32 bits of its operands answers an int32 whatever they are, `>>>` a uint32. */
const BITWISE: ReadonlyMap<string, (left: Range, right: Range) => IntegerRange> = new Map([
  [
    "js.bitand",
    (left, right) => {
      const bounds = [left, right].flatMap((range) => (isNatural(range) ? range.max : []));
      return bounds.length ? { min: 0, max: Math.min(...bounds) } : INT32;
    },
  ],
  ["js.bitor", withoutNewBits],
  ["js.bitxor", withoutNewBits],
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

type Relation = "eq" | "ne" | "lt" | "le" | "gt" | "ge";
const RELATIONS: readonly Relation[] = ["eq", "ne", "lt", "le", "gt", "ge"];

/** What each comparison asks, and whether it reads its i32 operands without a sign. */
const COMPARISONS: ReadonlyMap<string, { readonly relation: Relation; readonly unsigned: boolean }> = new Map(
  RELATIONS.flatMap((relation) =>
    [`f64.${relation}`, `i32.${relation}`, `i32.${relation}_s`, `i32.${relation}_u`].map(
      (op) => [op, { relation, unsigned: op.endsWith("_u") }] as const,
    ),
  ),
);

/** Whether the relation holds for every two numbers of the ranges, or `undefined` where it does for some only. */
function decided(relation: Relation, left: IntegerRange, right: IntegerRange): boolean | undefined {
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
const FAILS: IntegerRange = { min: 0, max: 0 };

function comparisonRange(op: string, left: Range, right: Range): Range {
  const comparison = COMPARISONS.get(op);
  if (!comparison) return undefined;
  const isReadAsIs = left && right && (!comparison.unsigned || (isNatural(left) && isNatural(right)));
  const answer = isReadAsIs ? decided(comparison.relation, left, right) : undefined;
  if (answer === undefined) return TRUTH;
  return answer ? HOLDS : FAILS;
}

export function binaryRange({ op, resultType }: IrInstrBinary, left: Range, right: Range): Range {
  const truth = comparisonRange(op, left, right);
  if (truth) return truth;
  const bits = BITWISE.get(op)?.(left, right);
  // An i32 that holds a uint32 past int32 is a negative number.
  if (bits) return asVal(resultType!)?.kind === "i32" ? (int32Range(bits) ?? INT32) : bits;
  return left && right && ARITHMETIC.get(op)?.(left, right);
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

export function unaryRange(op: IrUnop, operand: Range): Range {
  switch (op) {
    case "i32.eqz":
      return TRUTH;
    case "f64.convert_i32_s":
      return operand ?? INT32;
    case "i32.trunc_sat_f64_s":
      return operand ? { min: saturated(operand.min), max: saturated(operand.max) } : INT32;
    case "f64.floor":
    case "f64.ceil":
    case "f64.trunc":
      return operand;
    case "f64.abs": {
      if (!operand || operand.min >= 0) return operand;
      const { min, max } = operand;
      return { min: Math.max(-max, 0), max: Math.max(-min, max) };
    }
    default:
      return undefined;
  }
}
