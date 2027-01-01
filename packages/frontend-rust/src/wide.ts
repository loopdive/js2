// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Integers of 128 bits, each of which is two i64. */
import type { Value } from "./places.js";
import type { IrValueId } from "@loopdive/js2-core/ir/core/nodes.js";
import type { Numbers } from "./numbers.js";

export type Wide = readonly [low: IrValueId, high: IrValueId];

export const wideOf = ([low, high]: Value): Wide => [low!, high!];

const I64 = "i64";

/** Undefined: Rust's library has a function for it. */
export function calculatedWide(
  numbers: Numbers,
  operator: string,
  signed: boolean,
  left: Wide,
  right: Wide,
): Wide | undefined {
  const { binary } = operators(numbers);
  switch (operator) {
    case "Add": {
      const low = binary("add", left[0], right[0]);
      const carry = numbers.unary("i64.extend_i32_u", binary("lt_u", low, left[0]), I64);
      return [low, binary("add", binary("add", left[1], right[1]), carry)];
    }
    case "Sub": {
      const borrow = numbers.unary("i64.extend_i32_u", binary("lt_u", left[0], right[0]), I64);
      return [binary("sub", left[0], right[0]), binary("sub", binary("sub", left[1], right[1]), borrow)];
    }
    case "Mul": {
      const crossed = binary("add", binary("mul", left[0], right[1]), binary("mul", left[1], right[0]));
      return [binary("mul", left[0], right[0]), binary("add", highProduct(numbers, left[0], right[0], false), crossed)];
    }
    case "BitAnd":
      return [binary("and", left[0], right[0]), binary("and", left[1], right[1])];
    case "BitOr":
      return [binary("or", left[0], right[0]), binary("or", left[1], right[1])];
    case "BitXor":
      return [binary("xor", left[0], right[0]), binary("xor", left[1], right[1])];
    case "Shl":
    case "Shr":
      return shifted(numbers, operator, signed, left, right[0]);
    default:
      return undefined;
  }
}

export function comparedWide(numbers: Numbers, operator: string, signed: boolean, left: Wide, right: Wide): IrValueId {
  const { binary } = operators(numbers);
  if (operator === "Eq" || operator === "Ne") {
    const differs = binary("or", binary("xor", left[0], right[0]), binary("xor", left[1], right[1]));
    return binary(operator === "Eq" ? "eq" : "ne", differs, numbers.constant(I64, 0));
  }
  const name = operator.toLowerCase();
  const low = binary(`${name}_u`, left[0], right[0]);
  const high = binary(`${name}_${signed ? "s" : "u"}`, left[1], right[1]);
  return numbers.select(binary("eq", left[1], right[1]), low, high, "i32");
}

/** The upper half of the product of two i64. */
export function highProduct(numbers: Numbers, left: IrValueId, right: IrValueId, signed: boolean): IrValueId {
  const { binary } = operators(numbers);
  const half = numbers.constant(I64, 32);
  const mask = numbers.constant(I64, 0xffffffffn);
  const low = (value: IrValueId) => binary("and", value, mask);
  const high = (value: IrValueId) => binary("shr_u", value, half);
  const [a, b, c, d] = [low(left), high(left), low(right), high(right)];
  const first = binary("add", binary("mul", b, c), high(binary("mul", a, c)));
  const second = binary("add", binary("mul", a, d), low(first));
  const product = binary("add", binary("add", binary("mul", b, d), high(first)), high(second));
  if (!signed) return product;
  /** A negative number is 2^64 too large as one without a sign. */
  const surplus = (sign: IrValueId, other: IrValueId) =>
    binary("and", binary("shr_s", sign, numbers.constant(I64, 63)), other);
  return binary("sub", binary("sub", product, surplus(left, right)), surplus(right, left));
}

/** By `count`, which is less than 128. */
function shifted(numbers: Numbers, operator: "Shl" | "Shr", signed: boolean, value: Wide, count: IrValueId): Wide {
  const { binary } = operators(numbers);
  const zero = numbers.constant(I64, 0);
  const isLong = binary("ge_u", count, numbers.constant(I64, 64));
  const choose = (whenLong: IrValueId, otherwise: IrValueId) => numbers.select(isLong, whenLong, otherwise, I64);
  /** What crosses between the halves: shifted by 63 and then by the rest, because a shift by 64 is one by 0. */
  const rest = binary("xor", count, numbers.constant(I64, 63));
  const one = numbers.constant(I64, 1);
  if (operator === "Shl") {
    const moved = binary("shl", value[0], count);
    const crossing = binary("shr_u", binary("shr_u", value[0], one), rest);
    return [choose(zero, moved), choose(moved, binary("or", binary("shl", value[1], count), crossing))];
  }
  const shift = signed ? "shr_s" : "shr_u";
  const moved = binary(shift, value[1], count);
  const crossing = binary("shl", binary("shl", value[1], one), rest);
  const empty = signed ? binary("shr_s", value[1], numbers.constant(I64, 63)) : zero;
  return [choose(moved, binary("or", binary("shr_u", value[0], count), crossing)), choose(empty, moved)];
}

const operators = (numbers: Numbers) => ({
  binary: (name: string, left: IrValueId, right: IrValueId) => numbers.binary(name, I64, left, right),
});

/** The low bits of the sum or difference, and whether the exact one has more. A product: not at hand. */
export function overflowingWide(
  numbers: Numbers,
  operator: string,
  signed: boolean,
  left: Wide,
  right: Wide,
): readonly IrValueId[] | undefined {
  if (operator === "Mul") return undefined;
  const { binary } = operators(numbers);
  const result = calculatedWide(numbers, operator, signed, left, right)!;
  const isSum = operator === "Add";
  if (!signed) {
    const [small, large] = isSum ? [result, left] : [left, right];
    return [...result, comparedWide(numbers, "Lt", false, small, large)];
  }
  const first = binary("xor", left[1], isSum ? result[1] : right[1]);
  const second = binary("xor", isSum ? right[1] : left[1], result[1]);
  return [...result, binary("lt_s", binary("and", first, second), numbers.constant(I64, 0))];
}

/** The sum or difference, or the nearest number of 128 bits where it does not fit. */
export function saturatingWide(
  numbers: Numbers,
  operator: "Add" | "Sub",
  signed: boolean,
  left: Wide,
  right: Wide,
): Wide {
  const { binary } = operators(numbers);
  const [low, high, overflows] = overflowingWide(numbers, operator, signed, left, right) as [
    IrValueId,
    IrValueId,
    IrValueId,
  ];
  // All bits or none; with a sign, those of the largest number for a positive `left` and their opposite otherwise.
  const sign = binary("shr_s", left[1], numbers.constant(I64, 63));
  const limit: Wide = signed
    ? [binary("xor", sign, numbers.constant(I64, -1)), binary("xor", sign, numbers.constant(I64, (1n << 63n) - 1n))]
    : [numbers.constant(I64, operator === "Add" ? -1 : 0), numbers.constant(I64, operator === "Add" ? -1 : 0)];
  return [numbers.select(overflows, limit[0], low, I64), numbers.select(overflows, limit[1], high, I64)];
}
