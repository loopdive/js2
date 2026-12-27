// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** The known top of the stack, for the steps of `local-reference-facts.ts` that need more of it than the last value. */
import type { PackedCode } from "../../../wasm/physical/packed-code.js";
import type { Value } from "./reference-proofs.js";

export type Operands = (Value | undefined)[];
const MAX_CALL_OPERANDS = 32;
export type OperandEffect = readonly [pops: number, pushes: number];
const pushOperand: OperandEffect = [0, 1];
const replaceOperand: OperandEffect = [1, 1];
const combineOperands: OperandEffect = [2, 1];
const popOperand: OperandEffect = [1, 0];
const noOperandEffect: OperandEffect = [0, 0];

// Track just the known top suffix of the stack. Unrecognized or structured
// instructions reset it; unknown values from modeled instructions keep their
// positions so they cannot shift a reference to a different argument.
export function operandEffect(code: PackedCode, row: number): OperandEffect | undefined {
  switch (code.name(row)) {
    case "local.get":
    case "global.get":
    case "function.value":
    case "object.null":
    case "value.null":
    case "function.null":
    case "i32.const":
    case "i64.const":
    case "f32.const":
    case "f64.const":
      return pushOperand;
    case "object.as":
    case "object.non_null":
    case "object.is":
    case "object.is_null":
    case "integer.box":
    case "integer.unbox":
    case "local.tee":
    case "record.get":
    case "sequence.length":
    case "sequence.new_default":
    case "i32.eqz":
    case "i32.wrap_i64":
    case "i32.trunc_sat_f64_s":
    case "i32.trunc_sat_f64_u":
    case "f64.convert_i32_s":
    case "f64.convert_i32_u":
      return replaceOperand;
    case "object.same":
    case "sequence.new":
    case "sequence.get":
    case "sequence.get_unsigned":
    case "i32.add":
    case "i32.sub":
    case "i32.mul":
    case "i32.and":
    case "i32.or":
    case "i32.xor":
    case "i32.eq":
    case "i32.ne":
      return combineOperands;
    case "select":
      return [3, 1];
    case "record.set":
      return [2, 0];
    case "sequence.new_fixed":
      return [code.word(row, 1), 1];
    case "local.set":
    case "global.set":
    case "drop":
      return popOperand;
    case "nop":
      return noOperandEffect;
  }
}

export function trackOperands(operands: Operands, effect: OperandEffect | undefined, value: Value | undefined) {
  if (!effect) {
    operands.length = 0;
    if (value) operands.push(value); // A known single result can start a new suffix.
    return;
  }
  const [pops, pushes] = effect;
  operands.length = Math.max(0, operands.length - pops);
  if (pushes === 1) operands.push(value);
  else for (let at = 0; at < Math.min(pushes, MAX_CALL_OPERANDS); at++) operands.push(undefined);
  if (operands.length > MAX_CALL_OPERANDS) operands.splice(0, operands.length - MAX_CALL_OPERANDS);
}
