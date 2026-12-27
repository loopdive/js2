// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { numericSignature } from "../../../wasm/physical/numeric-signatures.js";
import { someInstruction, walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

type Types = ReturnType<typeof indexPhysicalTypes>["entries"];
/** How many values an instruction takes from the stack and leaves there. */
type Effect = readonly [taken: number, left: number];

function effectOf(mod: PhysicalModuleStorage<NeutralInstr>, types: Types, op: NeutralInstr): Effect | undefined {
  switch (op.op) {
    case "local.get":
    case "global.get":
    case "i32.const":
    case "i64.const":
    case "f64.const":
    case "object.null":
    case "value.null":
      return [0, 1];
    case "local.set":
    case "drop":
      return [1, 0];
    case "local.tee":
    case "record.get":
    case "object.is":
    case "object.as":
    case "object.is_null":
    case "object.non_null":
    case "integer.box":
    case "integer.unbox":
      return [1, 1];
    case "if":
    case "block":
      return op.blockType.kind === "type" ? undefined : [op.op === "if" ? 1 : 0, op.blockType.kind === "val" ? 1 : 0];
    case "call": {
      const { definition } = types[mod.functions[physicalFunctionIndex(mod, op.funcIdx)]!.typeIdx]!;
      return definition.kind === "func" ? [definition.params.length, definition.results.length] : undefined;
    }
    default: {
      const signature = numericSignature(op.op);
      return signature && [signature.params.length, 1];
    }
  }
}

/**
 * The position in `ops` where the code begins that computes the last value on the stack before the position `end`;
 * undefined where an instruction in between is none that this function knows.
 */
export function operandStart(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: Types,
  ops: readonly NeutralInstr[],
  end: number,
): number | undefined {
  let missing = 1;
  for (let i = end - 1; i >= 0; i--) {
    const effect = effectOf(mod, types, ops[i]!);
    if (!effect || effect[1] > missing) return undefined;
    missing += effect[0] - effect[1];
    if (missing === 0) return i;
  }
  return undefined;
}

/**
 * Only for the import-free projection of closedScalarInterface. Calls may
 * read other locals, but a local handler could observe the delayed owner
 * on a throw. Check once, only for bodies with a matching call.
 */
export function privateCallEnd(mod: PhysicalModuleStorage<NeutralInstr>, types: Types, body: NeutralInstr[]) {
  let allowed: boolean | undefined;
  return (ops: readonly NeutralInstr[], start: number, owner: number) => {
    for (let i = start; i < ops.length; i++) {
      const op = ops[i]!;
      if (op.op === "call") {
        if (operandStart(mod, types, ops, i + 1) !== start) return;
        allowed ??= !someInstruction(body, (instr) => instr.op === "try_table");
        return allowed ? i + 1 : undefined;
      }
      if (op.op === "local.get" && op.index !== owner) continue;
      if (op.op !== "global.get" && op.op !== "record.get" && op.op !== "i32.const" && op.op !== "f64.const") return;
    }
  };
}

export const sameLocal = (a: NeutralInstr | undefined, b: NeutralInstr | undefined): boolean =>
  a?.op === "local.get" && b?.op === "local.get" && a.index === b.index;

/** The key of the assignment at `call` whose receiver is the object itself. */
export type SetSites = (ops: readonly NeutralInstr[], call: number) => NeutralInstr | undefined;

/** Finds the keys of the calls (object, key, value, receiver) in `mod`. */
export function setKeys(mod: PhysicalModuleStorage<NeutralInstr>): SetSites {
  const types = indexPhysicalTypes(mod.types).entries;
  return (ops, call) => {
    const receiver = ops[call - 1];
    if (receiver?.op !== "local.get") return;
    const value = operandStart(mod, types, ops, call - 1);
    if (value === undefined || !sameLocal(ops[value - 2], receiver)) return;
    // The value can give the local another object than the one on the stack.
    let written = false;
    walkInstructionDag(ops.slice(value, call - 1), (op) => {
      written ||= (op.op === "local.set" || op.op === "local.tee") && op.index === receiver.index;
    });
    return written ? undefined : ops[value - 1];
  };
}
