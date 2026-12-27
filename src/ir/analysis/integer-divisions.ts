// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the front end writes the divisions of integers: `Math.floor(a / b)`, `Math.trunc(a / b)` and `a % b` (#9224). */
import type { IrValueId } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";

/** The quotient that `value` is, rounded down or towards zero. */
export function roundedQuotientOf(value: IrValueId, defs: Definitions): IrValueId | undefined {
  const operator = defs.operationOf(value);
  if (operator !== Op["f64.floor"] && operator !== Op["f64.trunc"]) return undefined;
  const quotient = defs.operandOf(value, 0);
  return isQuotient(quotient, defs) ? quotient : undefined;
}

export const isQuotient = (value: IrValueId, defs: Definitions): boolean => defs.operationOf(value) === Op["f64.div"];

/** The i64 remainder that `value` is as an f64, with the sign of the dividend. */
export function signedRemainderOf(value: IrValueId, defs: Definitions): IrValueId | undefined {
  if (defs.operationOf(value) !== Op["f64.copysign"]) return undefined;
  const remainder = defs.operandUnder(Op["f64.convert_i64_s"], defs.operandOf(value, 0));
  if (remainder === undefined || defs.operationOf(remainder) !== Op["i64.rem_s"]) return undefined;
  const dividend = defs.operandUnder(Op["i64.trunc_f64_s"], defs.operandOf(remainder, 0));
  return dividend === defs.operandOf(value, 1) ? remainder : undefined;
}
