// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Python's arithmetic on two numbers that are known. */
import { refuse } from "../diagnostics.js";
import { isBitOperator, isShift, type ArithmeticOperator, type BitOperator, type Node } from "../syntax.js";
import { bitResult, integer } from "./wide-integers.js";
import { raise } from "./errors.js";
import { type Constant, type Value, float, int } from "./values.js";

export type NumberConstant = Exclude<Constant, { kind: "str" }>;

/** An integer, if it is one that this compiler can represent. */
export const exact = (value: number, at: Node): Constant =>
  Number.isSafeInteger(value) ? int(value + 0) : refuse("an int beyond 2**53 - 1 is not supported", at);

/** What `int`, `math.floor` and the like make of a float, whose digits `cut` drops. */
export function toInteger(value: number, cut: (value: number) => number, at: Node): Value {
  if (Number.isNaN(value)) return raise("ValueError", "cannot convert float NaN to integer", at);
  if (!Number.isFinite(value)) return raise("OverflowError", "cannot convert float infinity to integer", at);
  return integer(BigInt(cut(value)));
}

/** Python's `left operator right` for two known numbers. */
export function calculatedNow(
  operator: ArithmeticOperator,
  one: NumberConstant,
  two: NumberConstant,
  at: Node,
): Constant {
  const left = Number(one.value);
  const right = Number(two.value);
  if (isBitOperator(operator)) return combined(operator, one, two, at);
  const isFloat = one.kind === "float" || two.kind === "float";
  const number = (value: number): Constant => (isFloat ? float(value) : exact(value, at));
  switch (operator) {
    case "+":
      return number(left + right);
    case "-":
      return number(left - right);
    case "*":
      return number(left * right);
    case "**":
      return isFloat || right < 0 ? float(power(left, right, at)) : exact(integerPower(left, right), at);
    case "@":
      return raise("TypeError", `unsupported operand type(s) for @: '${one.kind}' and '${two.kind}'`, at);
  }
  if (right === 0) return raise("ZeroDivisionError", BY_ZERO[operator][isFloat ? 0 : 1], at);
  if (operator === "/") return float(left / right);
  const remainder = left % right;
  const isOther = remainder !== 0 && remainder < 0 !== right < 0;
  if (operator === "%") return number(isOther ? remainder + right : withSign(remainder, right));
  if (!isFloat) return exact(Math.round((left - remainder) / right) - (isOther ? 1 : 0), at);
  const quotient = (left - remainder) / right - (isOther ? 1 : 0);
  return float(quotient !== 0 ? Math.round(quotient) : withSign(0, left / right));
}

/** `1 << 53`, which CPython's library uses. */
const MOST = 2n ** 53n;

function combined(operator: BitOperator, one: NumberConstant, two: NumberConstant, at: Node): Constant {
  if (one.kind === "float" || two.kind === "float")
    return raise("TypeError", `unsupported operand type(s) for ${operator}: '${one.kind}' and '${two.kind}'`, at);
  const [left, right] = [BigInt(one.value), BigInt(two.value)];
  const shift = isShift(operator);
  const value = bitResult(operator, left, right, at);
  const isTruth = !shift && one.kind === "bool" && two.kind === "bool";
  if (isTruth) return { kind: "bool", value: value !== 0n };
  // Unlike a sum, it surely is no rounded one.
  return value === MOST ? int(Number(MOST)) : exact(Number(value), at);
}

/** As the prelude raises them: for floats, and for integers. */
const BY_ZERO = {
  "/": ["float division by zero", "division by zero"],
  "//": ["float floor division by zero", "integer division or modulo by zero"],
  "%": ["float modulo by zero", "integer modulo by zero"],
} as const;

/** A zero takes the sign of `like`. */
const withSign = (value: number, like: number): number =>
  value !== 0 ? value : like < 0 || Object.is(like, -0) ? -0 : 0;

const integerPower = (base: number, exponent: number): number =>
  Math.abs(base) > 1 && exponent > 53 ? Infinity : Number(BigInt(base) ** BigInt(exponent));

/** The largest exponent whose power is calculated digit by digit. */
const MAX_EXPONENT = 5000;

/** A power of floats, rounded once: JavaScript's own can be off in the last digit. */
function power(base: number, exponent: number, at: Node): number {
  if (exponent === 0 || base === 1) return 1;
  if (Number.isNaN(base) || Number.isNaN(exponent)) return NaN;
  if (base === 0 && exponent < 0) return raise("ZeroDivisionError", "0.0 cannot be raised to a negative power", at);
  if (base === -1 && !Number.isFinite(exponent)) return 1;
  if (base === 0 || !Number.isFinite(base) || !Number.isFinite(exponent)) return base ** exponent;
  if (base < 0 && !Number.isInteger(exponent)) return refuse("a complex number is not supported", at);
  if (exponent === 0.5) return Math.sqrt(base);
  if (!Number.isInteger(2 * exponent) || Math.abs(exponent) > MAX_EXPONENT)
    return refuse("a power with this exponent is not supported", at);
  const result = Number.isInteger(exponent) ? wholePower(base, exponent) : halfPower(base, 2 * exponent);
  if (!Number.isFinite(result)) return raise("OverflowError", "(34, 'Numerical result out of range')", at);
  return Math.abs(result) < 2 ** -1022 ? refuse("a power so close to zero is not supported", at) : result;
}

/** Newton iteration from above stops at the largest integer whose square is at most n. */
export function integerRoot(n: bigint): bigint {
  if (n < 2n) return n;
  let x = 1n << BigInt(Math.ceil(n.toString(2).length / 2));
  for (;;) {
    const next = (x + n / x) >> 1n;
    if (next >= x) return x;
    x = next;
  }
}

/** Keep extra bits through the square root to avoid rounding the integer power first. */
function halfPower(base: number, twice: number): number {
  const [digits, shift] = binary64(base);
  const size = digits ** BigInt(Math.abs(twice));
  const exponent = shift * twice;
  // Make the remaining power of two even and keep at least 64 root bits.
  const pad = 128 + (twice < 0 ? 2 * Math.ceil(size.toString(2).length / 2) : 0) + Math.abs(exponent % 2);
  const numerator = (twice < 0 ? 1n : size) << BigInt(pad);
  const denominator = twice < 0 ? size : 1n;
  const root = integerRoot(numerator / denominator);
  return scaled(root * root * denominator === numerator ? root : root | 1n, (exponent - pad) / 2);
}

function wholePower(base: number, exponent: number): number {
  const [digits, shift] = fraction(base);
  const size = digits ** BigInt(Math.abs(exponent));
  if (exponent > 0) return scaled(size, shift * exponent);
  // Enough binary digits for one rounding; the last one tells whether there are more.
  const bits = size.toString(2).length + 64;
  const quotient = (1n << BigInt(bits)) / (size < 0n ? -size : size);
  return scaled((quotient | 1n) * (size < 0n ? -1n : 1n), shift * exponent - bits);
}

/** Exact nonnegative finite binary64 value as mantissa times 2**shift, including subnormals. */
export function binary64(n: number): readonly [bigint, number] {
  const bits = new DataView(new ArrayBuffer(8));
  bits.setFloat64(0, n);
  const exponent = bits.getUint16(0) >> 4;
  const mantissa = (bits.getBigUint64(0) & ((1n << 52n) - 1n)) + (exponent ? 1n << 52n : 0n);
  return [mantissa, Math.max(1, exponent) - 1075];
}

/** `value` as an integer times a power of two. */
function fraction(value: number): readonly [bigint, number] {
  let shift = 0;
  while (!Number.isInteger(value)) {
    value *= 2;
    shift--;
  }
  return [BigInt(value), shift];
}

function scaled(size: bigint, shift: number): number {
  const spare = Math.max(0, size.toString(2).length - 60);
  // An odd digit stands for all that are cut off, which a tie depends on.
  const cut = size / (1n << BigInt(spare));
  const kept = spare && cut << BigInt(spare) !== size ? cut | 1n : cut;
  const total = shift + spare;
  const half = Math.trunc(total / 2);
  return Number(kept) * 2 ** half * 2 ** (total - half);
}

/** Python's `sum` of floats and integers, which carries what each addition loses (Neumaier). */
export function summed(values: readonly NumberConstant[], at: Node): Constant {
  let total = values[0]!;
  let index = 1;
  for (; index < values.length && total.kind !== "float"; index++)
    total = calculatedNow("+", total, values[index]!, at) as NumberConstant;
  let sum = Number(total.value);
  let lost = 0;
  for (; index < values.length; index++) {
    const { kind, value } = values[index]!;
    const next = sum + Number(value);
    if (kind === "float") {
      const [large, small] =
        Math.abs(sum) >= Math.abs(value as number) ? [sum, value as number] : [value as number, sum];
      lost += large - next + small;
    }
    sum = next;
  }
  if (total.kind !== "float") return total;
  return float(lost && Number.isFinite(lost) ? sum + lost : sum);
}
