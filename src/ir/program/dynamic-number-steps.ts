// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The integer steps on a Number that the Array.prototype algorithms and CreateListFromArrayLike
 * (`dynamic-function-methods.ts`) share: the truncation of a converted value and its clamp at 0.
 */
import type { IrInstr, IrValueId } from "../core/nodes.js";
import type { ObjectStaticBuilders } from "./dynamic-object-statics.js";
import { BOOLEAN, F64, numberConst } from "./dynamic-value-types.js";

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

/**
 * ToNumber(`value`) truncated toward zero, into `result`. It is not ToIntegerOrInfinity (§7.1.5): NaN stays NaN and
 * -0 stays -0, because every caller clamps the result next ({@link nonNegative}, or indexOf's start) and that clamp
 * answers both.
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
