// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** How the front end writes the divisions of integers: `Math.floor(a / b)`, `Math.trunc(a / b)` and `a % b` (#9224). */
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { calledIntrinsic } from "../core/node-questions.js";
import type { IrValueId, IrInstr, IrInstrIf, IrInstrCall } from "../core/nodes.js";
import { Op } from "../packed/codes.js";
import type { Definitions } from "../packed/definitions.js";

/** The quotient that `value` is, rounded down or towards zero. */
export function roundedQuotientOf(value: IrValueId, defs: Definitions): IrValueId | undefined {
  const operator = defs.operationOf(value);
  if (operator !== Op["f64.floor"] && operator !== Op["f64.trunc"]) return undefined;
  const quotient = defs.operandOf(value, 0);
  return isQuotient(quotient, defs) ? quotient : undefined;
}

/** The dividend and the divisor of a rounded quotient, also of one that `divideIntegers` made an i32. */
export function divisionOf(value: IrValueId, defs: Definitions): readonly [IrValueId, IrValueId] | undefined {
  const quotient = roundedQuotientOf(value, defs);
  if (quotient !== undefined) return [defs.operandOf(quotient, 0), defs.operandOf(quotient, 1)];
  const division = defs.operandUnder(Op["f64.convert_i32_s"], value);
  if (division === undefined || defs.operationOf(division) !== Op["i32.div_s"]) return undefined;
  const dividend = defs.operandUnder(Op["i32.trunc_sat_f64_s"], defs.operandOf(division, 0));
  return dividend === undefined ? undefined : [dividend, defs.operandOf(division, 1)];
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

export function isRemainderCall(instr: IrInstr): instr is IrInstrCall {
  if (instr.kind !== "call") return false;
  const symbol = calledIntrinsic(instr);
  return symbol === FMOD_FN || symbol === FMOD_EARLY_MAGNITUDE_FN;
}

/** The slow arm must answer just the native remainder. */
export function remainderFallback(instr: IrInstrIf) {
  const [fallback] = instr.else;
  if (instr.else.length === 1 && fallback?.result === instr.elseValue && isRemainderCall(fallback)) return fallback;
}
