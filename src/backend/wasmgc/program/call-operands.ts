// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9025) Where the first operand of a call is computed, for the passes that predict what a call receives. */
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

/** Answers, for the call at `ops[at]`, the place of the instruction that leaves its first operand on the stack. */
export function firstOperandReader(mod: PhysicalModuleStorage<NeutralInstr>) {
  const types = indexPhysicalTypes(mod.types).entries;
  /** What a call of `funcIdx` takes, if it answers one value or none. */
  const signature = (call: Extract<NeutralInstr, { op: "call" }>) => {
    const callee = mod.functions[physicalFunctionIndex(mod, call.funcIdx)];
    const type = callee && types[callee.typeIdx]?.definition;
    return type?.kind === "func" ? type : undefined;
  };
  /** How many operands an instruction that leaves one value takes, `undefined` for any other instruction. */
  const operandCount = (op: NeutralInstr): number | undefined => {
    switch (op.op) {
      case "local.get":
      case "global.get":
      case "i32.const":
      case "f64.const":
      case "object.null":
        return 0;
      case "local.tee":
      case "object.as":
      case "f64.neg":
      case "f64.convert_i32_s":
      case "f64.convert_i32_u":
        return 1;
      case "f64.add":
      case "f64.sub":
      case "f64.mul":
      case "f64.div":
        return 2;
      case "call": {
        const type = signature(op);
        return type?.results.length === 1 ? type.params.length : undefined;
      }
      default:
        return undefined;
    }
  };
  return (ops: readonly NeutralInstr[], at: number): number | undefined => {
    const call = ops[at];
    const count = call?.op === "call" ? signature(call)?.params.length : undefined;
    if (!count) return undefined;
    let next = at;
    for (let pending = count - 1; pending > 0; ) {
      const op = ops[--next];
      const operands = op && operandCount(op);
      if (operands === undefined) return undefined;
      pending += operands - 1;
    }
    return next > 0 ? next - 1 : undefined;
  };
}
