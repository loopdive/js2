// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The integer steps on a Number that the Array.prototype algorithms and CreateListFromArrayLike
 * (`dynamic-function-methods.ts`) share: the truncation of a converted value and its clamp at 0.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { F64, booleanOf, numberConst, numberOf } from "./dynamic-value-types.js";

/** Instructions over a whole Number into the f64 `result`. */
type WholeArm = (whole: IrValueId, result: IrValueId) => IrInstr[];

/** max(0, `value`) into `result` (NaN gives 0). */
export function nonNegative(
  b: Pick<ObjectStaticBuilders, "fresh" | "branch">,
  value: IrValueId,
  result: IrValueId,
): IrInstr[] {
  const [zero, positive] = [b.fresh(), b.fresh()];
  return [
    numberConst(0, zero),
    booleanOf("f64.gt", value, zero, positive),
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

/**
 * ToNumber(`value`) truncated toward zero, into `result`. It is not ToIntegerOrInfinity (§7.1.5): NaN stays NaN and
 * -0 stays -0, because every caller clamps the result next ({@link nonNegative}, or a relative index's clamp) and that
 * clamp answers both.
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

/**
 * (#7914) ToIntegerOrInfinity(`value`) as {@link truncatedNumber}, into the f64 `result` through `negative` where it is
 * below 0, else `other` (NaN and -0 included, which `other` clamps).
 */
export function bySign(
  b: Pick<ObjectStaticBuilders, "fresh" | "toNumber" | "branch">,
  instr: IrInstr,
  value: IrValueId,
  negative: WholeArm,
  other: WholeArm,
  result: IrValueId,
): IrInstr[] {
  const [whole, zero, below] = Array.from({ length: 3 }, b.fresh);
  return [
    ...truncatedNumber(b, instr, value, whole),
    numberConst(0, zero),
    booleanOf("f64.lt", whole, zero, below),
    b.branch(
      below,
      (r) => negative(whole, r),
      (r) => other(whole, r),
      result,
      F64,
    ),
  ];
}

/** (#7914) `value` - 1 into `result`: the last index of an array-like of `value` elements. */
export function minusOne(b: Pick<ObjectStaticBuilders, "fresh">, value: IrValueId, result: IrValueId): IrInstr[] {
  const one = b.fresh();
  return [numberConst(1, one), numberOf("f64.sub", value, one, result)];
}
