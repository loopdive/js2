// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Exact integers during evaluation. Never round a wide result into a residual scalar. */
import { refuse } from "../diagnostics.js";
import { isBitOperator, isShift, type ArithmeticOperator, type BitOperator, type Node } from "../syntax.js";
import { raise } from "./errors.js";
import { float, int, type Value, type Constant, type Wide } from "./values.js";

export const MAX_BITS = 4_000_000;
const LIMIT = BigInt(Number.MAX_SAFE_INTEGER);
export const integer = (n: bigint): Constant | Wide =>
  n <= LIMIT && n >= -LIMIT ? int(Number(n)) : { kind: "wide", value: n };

export function bitResult(op: BitOperator, a: bigint, b: bigint, at: Node): bigint {
  if (isShift(op) && b < 0n) return raise("ValueError", "negative shift count", at);
  if (isShift(op) && !a) return 0n;
  if (op === "<<" && b > MAX_BITS) return refuse("left shift too large to evaluate", at);
  switch (op) {
    case "<<":
      return a << b;
    case ">>":
      return a >> b;
    case "&":
      return a & b;
    case "^":
      return a ^ b;
    case "|":
      return a | b;
  }
}

function floorDiv(a: bigint, b: bigint, mod: boolean, at: Node): bigint {
  if (!b) return raise("ZeroDivisionError", mod ? "integer modulo by zero" : "integer division or modulo by zero", at);
  const rest = a % b;
  const adjust = rest !== 0n && rest < 0n !== b < 0n;
  return mod ? (adjust ? rest + b : rest) : a / b - (adjust ? 1n : 0n);
}

/** The three-argument form of pow reduces every intermediate product. */
export function modularPower(base: Value, exponent: Value, modulus: Value, at: Node): Value {
  const part = (v: Value): bigint => {
    if (v.kind === "int" || v.kind === "bool" || v.kind === "wide") return BigInt(v.value);
    if (v.kind === "dynamic" || v.kind === "split integer" || v.kind === "instance")
      return refuse("modular exponentiation needs known integer operands", at);
    return raise("TypeError", "pow() 3rd argument not allowed unless all arguments are integers", at);
  };
  let x = part(base),
    n = part(exponent);
  const m = part(modulus);
  if (!m) return raise("ValueError", "pow() 3rd argument cannot be 0", at);
  const size = m < 0n ? -m : m;
  if (size === 1n) return int(0);
  x = floorDiv(x, size, true, at);
  if (n < 0n) {
    // Track the coefficient of x in Euclid's algorithm.
    let a = size,
      b = x,
      u = 0n,
      v = 1n;
    while (b) {
      const q = a / b;
      [a, b] = [b, a % b];
      [u, v] = [v, u - q * v];
    }
    if (a !== 1n) return raise("ValueError", "base is not invertible for the given modulus", at);
    x = u;
    n = -n;
  }
  let result = 1n;
  for (; n; n >>= 1n) {
    if (n & 1n) result = (result * x) % size;
    x = (x * x) % size;
  }
  return integer(floorDiv(result, m, true, at));
}

export function asFloat(n: bigint, at: Node) {
  const value = Number(n);
  return Number.isFinite(value) ? float(value) : raise("OverflowError", "int too large to convert to float", at);
}

/** Divide before rounding so two huge operands can have a small quotient.
 * At the subnormal boundary a single unit is 2**-1074. */
function ratio(a: bigint, b: bigint, at: Node): Value {
  if (!b) return raise("ZeroDivisionError", "division by zero", at);
  const sign = a < 0n !== b < 0n ? -1 : 1;
  if (!a) return float(sign * 0);
  const x = a < 0n ? -a : a,
    y = b < 0n ? -b : b;
  let power = x.toString(2).length - y.toString(2).length;
  if (x << BigInt(-power) < y) power--;
  const unit = Math.max(-1074, power - 52);
  const numerator = x << BigInt(Math.max(0, -unit)),
    divisor = y << BigInt(Math.max(0, unit));
  const digits = numerator / divisor,
    extra = 2n * (numerator % divisor);
  const up = extra > divisor || (extra === divisor && digits % 2n === 1n);
  const result = sign * Number(up ? digits + 1n : digits) * 2 ** unit;
  return Number.isFinite(result)
    ? float(result)
    : raise("OverflowError", "integer division result too large for a float", at);
}

function fits(op: ArithmeticOperator, x: number, y: number): boolean {
  switch (op) {
    case "+":
      return Number.isSafeInteger(x + y);
    case "-":
      return Number.isSafeInteger(x - y);
    case "*":
      return Number.isSafeInteger(x * y);
    case "**":
      return y < 0 || Math.abs(x) <= 1 || (y <= 53 && Number.isSafeInteger(x ** y));
    default:
      return true;
  }
}

/** Stay on the common number path until a result can cross its exact range. */
export function wideOperation(op: ArithmeticOperator, left: Value, right: Value, at: Node): Value | undefined {
  const wide = left.kind === "wide" || right.kind === "wide";
  if (
    (left.kind !== "int" && left.kind !== "bool" && left.kind !== "wide") ||
    (right.kind !== "int" && right.kind !== "bool" && right.kind !== "wide")
  )
    return undefined;
  if (
    !wide &&
    (isBitOperator(op)
      ? left.kind === "bool" && right.kind === "bool" && !isShift(op)
      : fits(op, Number(left.value), Number(right.value)))
  )
    return undefined;
  const a = BigInt(left.value),
    b = BigInt(right.value);
  if (isBitOperator(op)) return integer(bitResult(op, a, b, at));
  switch (op) {
    case "+":
      return integer(a + b);
    case "-":
      return integer(a - b);
    case "*":
      return integer(a * b);
    case "/":
      return ratio(a, b, at);
    case "//":
    case "%":
      return integer(floorDiv(a, b, op === "%", at));
    case "**":
      if (b < 0n || ((a > 1n || a < -1n) && b * BigInt(a.toString(2).length - 1) > MAX_BITS))
        return refuse("power outside the supported integer range", at);
      return integer(a ** b);
    default:
      return refuse("unsupported wide integer operator " + op, at);
  }
}
