// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9120) Which instructions may run where the program would not have run them. The effects of an instruction do not say
 * so: a read that traps for null writes nothing and throws nothing.
 */
import { PURE_MATH_INTRINSIC_IDS } from "../core/intrinsic-vocabulary.js";
import type { IrInstr, IrValueId } from "../core/nodes.js";

const MATH: ReadonlySet<string> = new Set(PURE_MATH_INTRINSIC_IDS);

/** Whether `instr` gives a result for all operands. A kind or an intrinsic that is not listed may fail. */
export function neverFails(instr: IrInstr): boolean {
  switch (instr.kind) {
    case "const":
    case "select":
    case "slot.read":
      return true;
    case "unary":
      return instr.op !== "i64.trunc_f64_s";
    case "binary":
      // `i32.div_s` only divides by a constant of at least 2.
      return instr.op !== "i64.rem_s";
    case "intrinsic":
      return MATH.has(instr.id);
    case "global.get":
      // One that holds an instance is read as a non-null reference.
      return instr.resultType?.kind !== "class";
    default:
      return false;
  }
}

/** What `instr` reads from, if it can only fail because that is null. */
export function receiverOf(instr: IrInstr): IrValueId | undefined {
  switch (instr.kind) {
    case "object.get":
    case "class.get":
    case "string.len":
      return instr.value;
    case "vec.len":
      return instr.vec;
    case "refcell.get":
      return instr.cell;
    default:
      return undefined;
  }
}
