// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Rust's operators on integers of up to 64 bits, with what they say about an overflow. */
import type { IrValueId } from "../../ir/core/nodes.js";
import { bitsOf, carrierOf, type Integer, type Numbers } from "./numbers.js";
import { highProduct } from "./wide.js";

const CALCULATIONS: Readonly<Record<string, readonly [signed: string, unsigned: string]>> = {
  Add: ["add", "add"],
  Sub: ["sub", "sub"],
  Mul: ["mul", "mul"],
  Div: ["div_s", "div_u"],
  Rem: ["rem_s", "rem_u"],
  BitAnd: ["and", "and"],
  BitOr: ["or", "or"],
  BitXor: ["xor", "xor"],
  Shl: ["shl", "shl"],
  Shr: ["shr_s", "shr_u"],
  Eq: ["eq", "eq"],
  Ne: ["ne", "ne"],
  Lt: ["lt_s", "lt_u"],
  Le: ["le_s", "le_u"],
  Gt: ["gt_s", "gt_u"],
  Ge: ["ge_s", "ge_u"],
};

export const isComparison = (operator: string): boolean => /^(?:Eq|Ne|Lt|Le|Gt|Ge)$/.test(operator);
export const isShift = (operator: string): boolean => /^Sh[lr]$/.test(operator);

/** Both operands are of the kind of `type`; the count of a shift already is less than its bits. */
export function calculated(
  numbers: Numbers,
  operator: string,
  type: Integer,
  left: IrValueId,
  right: IrValueId,
): IrValueId {
  const names = CALCULATIONS[operator];
  if (!names) throw new Error(`rust: no integer operator ${operator}`);
  const result = numbers.binary(names[type.signed ? 0 : 1], carrierOf(type.kind), left, right);
  // The other operators keep a narrow number within its bits.
  return /^(?:Add|Sub|Mul|Div|Shl)$/.test(operator) ? numbers.narrowed(type.kind, result) : result;
}

/** The result of `Add`, `Sub` or `Mul` that keeps the low bits, and whether the exact one has more. */
export function overflowing(
  numbers: Numbers,
  operator: string,
  type: Integer,
  left: IrValueId,
  right: IrValueId,
): readonly [result: IrValueId, overflows: IrValueId] {
  const { kind, signed } = type;
  const result = calculated(numbers, operator, type, left, right);
  const carrier = carrierOf(kind) as "i32" | "i64";
  if (bitsOf(kind) < 32) {
    const exact = numbers.binary(CALCULATIONS[operator]![0], "i32", left, right);
    return [result, numbers.binary("ne", "i32", exact, result)];
  }
  if (operator === "Mul") return [result, productOverflows(numbers, type, left, right, result)];
  if (!signed)
    return [
      result,
      operator === "Add" ? numbers.binary("lt_u", carrier, result, left) : numbers.binary("lt_u", carrier, left, right),
    ];
  // The sign of the result is wrong: it differs from that of both summands, for a difference with the second negated.
  const first = numbers.binary("xor", carrier, left, operator === "Add" ? result : right);
  const second = numbers.binary("xor", carrier, operator === "Add" ? right : left, result);
  const sign = numbers.binary("and", carrier, first, second);
  return [result, numbers.binary("lt_s", carrier, sign, numbers.constant(kind, 0))];
}

function productOverflows(
  numbers: Numbers,
  { kind, signed }: Integer,
  left: IrValueId,
  right: IrValueId,
  result: IrValueId,
): IrValueId {
  if (kind === "i32") {
    const wide = (value: IrValueId) => numbers.integerAs(value, { kind, signed }, "i64");
    return numbers.binary("ne", "i64", numbers.binary("mul", "i64", wide(left), wide(right)), wide(result));
  }
  const high = highProduct(numbers, left, right, signed);
  const expected = signed
    ? numbers.binary("shr_s", "i64", result, numbers.constant("i64", 63))
    : numbers.constant("i64", 0);
  return numbers.binary("ne", "i64", high, expected);
}

/** `Add` or `Sub`, or the nearest number of the type where the result does not fit. */
export function saturating(
  numbers: Numbers,
  operator: "Add" | "Sub",
  type: Integer,
  left: IrValueId,
  right: IrValueId,
): IrValueId {
  const { kind, signed } = type;
  const carrier = carrierOf(kind);
  const [result, overflows] = overflowing(numbers, operator, type, left, right);
  const bits = BigInt(bitsOf(kind));
  let limit: IrValueId;
  if (signed) {
    const isNegative = numbers.binary("lt_s", carrier, left, numbers.constant(kind, 0));
    const [smallest, largest] = [-(1n << (bits - 1n)), (1n << (bits - 1n)) - 1n];
    limit = numbers.select(isNegative, numbers.constant(kind, smallest), numbers.constant(kind, largest), carrier);
  } else limit = numbers.constant(kind, operator === "Add" ? (1n << bits) - 1n : 0);
  return numbers.select(overflows, limit, result, carrier);
}

/** -1, 0 or 1, as `Ordering` has them. */
export function ordering(numbers: Numbers, isGreater: IrValueId, isLess: IrValueId): IrValueId {
  return numbers.binary("sub", "i32", isGreater, isLess);
}
