// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Runtime integers split at a billion. In particular a host clock reading
 * fits into a scalar in milliseconds but loses low bits in nanoseconds.
 * Keep a floor quotient and a nonnegative remainder until an operation
 * explicitly asks for a float or a decimal rendering. */
import { refuse } from "../diagnostics.js";
import type { Node, ArithmeticOperator, ComparisonOperator } from "../syntax.js";
import type { Residual } from "./residual.js";
import { calculated, compared } from "./scalars.js";
import { float, int, type Scalar, type SplitInteger, type Value, typeName } from "./values.js";

const BASE = 1_000_000_000;

function parts(r: Residual, v: Value, at: Node): SplitInteger {
  if (v.kind === "split integer") return v;
  if (v.kind === "wide" || v.kind === "int" || v.kind === "bool") {
    const n = BigInt(v.value),
      base = BigInt(BASE);
    const lo = ((n % base) + base) % base;
    const hi = Number((n - lo) / base);
    if (!Number.isSafeInteger(hi)) return refuse("integer too large for split arithmetic", at);
    return { kind: "split integer", hi: int(hi), lo: int(Number(lo)) };
  }
  if (v.kind !== "dynamic" || v.type !== "int") return refuse("expected an integer operand", at);
  return {
    kind: "split integer",
    hi: calculated(r, "//", v, int(BASE), at)!,
    lo: calculated(r, "%", v, int(BASE), at)!,
  };
}

export function asNumber(r: Residual, v: SplitInteger, at: Node): Scalar {
  const { hi, lo } = v;
  // Small negative differences have hi == -1. In that case the
  // subtraction is exact, with no rounding of a large timestamp.
  return calculated(r, "+", calculated(r, "*", hi, float(BASE), at)!, lo, at)!;
}

export function splitCalculation(r: Residual, op: ArithmeticOperator, left: Value, right: Value, at: Node): Value {
  const number = (v: Value) => (v.kind === "split integer" ? asNumber(r, v, at) : v);
  if (op === "/" || typeName(left) === "float" || typeName(right) === "float")
    return calculated(r, op, number(left), number(right), at) ?? refuse("unsupported operand for split integer", at);
  const a = parts(r, left, at);
  if (op === "%" && right.kind === "int" && right.value > 0 && BASE % right.value === 0)
    return calculated(r, "%", a.lo, right, at)!;
  if (op === "//" && right.kind === "int" && right.value === BASE) return a.hi;
  if (op !== "+" && op !== "-") return refuse("split integer arithmetic does not support " + op, at);
  const b = parts(r, right, at);
  const low = calculated(r, op, a.lo, b.lo, at)!;
  const carry = calculated(r, "//", low, int(BASE), at)!;
  const high = calculated(r, op, a.hi, b.hi, at)!;
  return {
    kind: "split integer",
    hi: calculated(r, "+", high, carry, at)!,
    lo: calculated(r, "%", low, int(BASE), at)!,
  };
}

export function splitComparison(r: Residual, op: ComparisonOperator, left: Value, right: Value, at: Node): Scalar {
  const a = parts(r, left, at),
    b = parts(r, right, at);
  const same = compared(r, "==", a.hi, b.hi)!;
  const lo = compared(r, op, a.lo, b.lo)!;
  const hi = compared(r, op, a.hi, b.hi)!;
  if (same.kind === "bool") return same.value ? lo : hi;
  return r.hold(
    "bool",
    r.make({ kind: "conditional", condition: r.of(same), whenTrue: r.of(lo), whenFalse: r.of(hi) }),
  );
}
