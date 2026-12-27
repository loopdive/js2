// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { numericSignature } from "../../../wasm/physical/numeric-signatures.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";

type Types = ReturnType<typeof indexPhysicalTypes>["entries"];
/** How many values an instruction takes from the stack and leaves there. */
export type StackEffect = readonly [taken: number, left: number];

/**
 * The effect of `op`; undefined for one that this function does not know, or behind which nothing runs. Of those it
 * knows, only a call, and what a block, loop or `if` holds, can throw or branch: `literal-tables.ts` relies on it.
 */
export function stackEffect(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: Types,
  op: NeutralInstr,
): StackEffect | undefined {
  switch (op.op) {
    case "local.get":
    case "global.get":
    case "i32.const":
    case "i64.const":
    case "f64.const":
    case "object.null":
    case "value.null":
    case "function.value":
      return [0, 1];
    case "nop":
      return [0, 0];
    case "local.set":
    case "global.set":
    case "drop":
      return [1, 0];
    case "record.set":
      return [2, 0];
    case "sequence.set":
      return [3, 0];
    case "local.tee":
    case "record.get":
    case "object.is":
    case "object.as":
    case "object.is_null":
    case "object.non_null":
    case "integer.box":
    case "integer.unbox":
    case "sequence.length":
    case "value.to_object":
    case "value.from_object":
      return [1, 1];
    case "sequence.get":
    case "sequence.get_unsigned":
    case "object.same":
      return [2, 1];
    case "select":
      return [3, 1];
    case "sequence.new_fixed":
      return [op.length, 1];
    case "record.new": {
      const definition = types[op.type]?.definition;
      const type = definition?.kind === "sub" ? definition.type : definition;
      return type?.kind === "struct" ? [type.fields.length, 1] : undefined;
    }
    case "if":
    case "block":
    case "loop":
      return op.blockType.kind === "type" ? undefined : [op.op === "if" ? 1 : 0, op.blockType.kind === "val" ? 1 : 0];
    case "call": {
      const { definition } = types[mod.functions[physicalFunctionIndex(mod, op.funcIdx)]!.typeIdx]!;
      return definition.kind === "func" ? [definition.params.length, definition.results.length] : undefined;
    }
    case "function.call": {
      const definition = types[op.type]?.definition;
      return definition?.kind === "func" ? [definition.params.length + 1, definition.results.length] : undefined;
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
    const effect = stackEffect(mod, types, ops[i]!);
    if (!effect || effect[1] > missing) return undefined;
    missing += effect[0] - effect[1];
    if (missing === 0) return i;
  }
  return undefined;
}

export const readsLocal = (op: NeutralInstr | undefined, index: number): boolean =>
  op?.op === "local.get" && op.index === index;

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
