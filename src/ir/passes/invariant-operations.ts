// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Operations the loop pass can reuse when their inputs do not change. */
import { FMOD_EARLY_MAGNITUDE_FN, FMOD_FN } from "../../shared/contracts/number-remainder-helpers.js";
import { mayTrap } from "../analysis/speculation.js";
import { calledIntrinsic } from "../core/node-questions.js";
import { collectUses, directUses, type IrInstr, type IrValueId } from "../core/nodes.js";
import { isWordOperator } from "../core/number-operators.js";

/** Operators that take several machine instructions, or a slow one. */
const SLOW_OPERATORS: ReadonlySet<string> = new Set([
  "f32.div",
  "f32.sqrt",
  "f64.div",
  "f64.sqrt",
  "i32.trunc_sat_f64_s",
  "f64x2.splat",
]);

/** It takes about as long as a read of a local, so it is only copied, for something else that moves. */
export function isCheap(instr: IrInstr, nativeStrings: boolean): boolean {
  switch (instr.kind) {
    case "coerce.to_externref":
      return nativeStrings;
    case "const":
    case "select":
    case "slot.read":
      return true;
    case "unary":
      return !SLOW_OPERATORS.has(instr.op);
    case "binary":
      return !SLOW_OPERATORS.has(instr.op) && !mayTrap(instr.op) && !isWordOperator(instr.op);
    default:
      return false;
  }
}

export function isRemainderCall(instr: IrInstr): boolean {
  if (instr.kind !== "call") return false;
  const symbol = calledIntrinsic(instr);
  return symbol === FMOD_FN || symbol === FMOD_EARLY_MAGNITUDE_FN;
}

/** Keep the potentially trapping conversions and remainder under their original guard.
 * Only the exact native fallback and the arithmetic emitted by emitNumberRemainder qualify. */
export function isGuardedRemainder(instr: IrInstr): boolean {
  if (instr.kind !== "if" || instr.else.length !== 1) return false;
  const fallback = instr.else[0]!;
  if (fallback.result !== instr.elseValue || !isRemainderCall(fallback)) return false;
  return instr.then.every(
    (step) =>
      step.kind === "const" ||
      (step.kind === "unary" && (step.op === "i64.trunc_f64_s" || step.op === "f64.convert_i64_s")) ||
      (step.kind === "binary" && (step.op === "i64.rem_s" || step.op === "f64.copysign")),
  );
}

/** A guarded remainder moves as one value. Check the guard and both arms, excluding their own definitions. */
export function invariantInputs(instr: IrInstr): readonly IrValueId[] {
  if (instr.kind !== "if") return directUses(instr);
  const local = new Set([...instr.then, ...instr.else].map((step) => step.result));
  return collectUses(instr, { deep: true }).filter((value) => !local.has(value));
}
