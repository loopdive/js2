// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9120) Which instructions may run where the program would not have run them. The effects of an instruction do not say
 * so: a read that traps for null writes nothing and throws nothing.
 */
import { PURE_MATH_INTRINSIC_IDS } from "../core/intrinsic-vocabulary.js";
import { machineOperator } from "../core/machine-operators.js";
import type { IrInstr, IrInstrBinary, IrValueId } from "../core/nodes.js";

const TOTAL: ReadonlySet<string> = new Set([...PURE_MATH_INTRINSIC_IDS, "js.extern.is_undefined"]);

/** What gives a value. */
export interface Definitions {
  get(value: IrValueId): IrInstr | undefined;
}

/** Whether `instr` gives a result for all operands. A kind or an intrinsic that is not listed may fail. */
export function neverFails(instr: IrInstr, definitions: Definitions): boolean {
  switch (instr.kind) {
    case "const":
    case "select":
    case "slot.read":
    case "class.instanceof":
      return true;
    case "unary":
      return instr.op !== "i64.trunc_f64_s";
    case "binary":
      return !mayTrap(instr.op) || dividesByConstant(instr, definitions);
    case "intrinsic":
      return TOTAL.has(instr.id);
    case "global.get":
      // One that holds an instance is read as a non-null reference.
      return instr.resultType?.kind !== "class";
    default:
      return false;
  }
}

/** A division of integers fails for a divisor of 0, which f64 has an answer for. */
export const mayTrap = (op: IrInstrBinary["op"]): boolean =>
  op === "i32.div_s" || op === "i64.rem_s" || machineOperator(op)?.mayTrap === true;

/** Neither by zero, nor by -1, whose quotient of the smallest number does not fit. */
function dividesByConstant({ rhs }: IrInstrBinary, definitions: Definitions): boolean {
  const divisor = definitions.get(rhs);
  if (divisor?.kind !== "const") return false;
  const { value } = divisor;
  return (value.kind === "i32" || value.kind === "i64") && value.value > 0;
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
