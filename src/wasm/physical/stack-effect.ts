// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../model/instructions.js";
import type { TypeDef } from "../model/module-records.js";
import type { LoweredInstr, NeutralInstr } from "../model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "./module-reservations.js";
import { numericSignature } from "./numeric-signatures.js";
import type { PackedStorage } from "./packed-code.js";
import { indexPhysicalTypes } from "./type-layout.js";
import { physicalFunctionIndex } from "./validate-module.js";

/** How many values an instruction takes from the stack and leaves there. */
export type StackEffect = readonly [taken: number, left: number];

/** The effect of an instruction; undefined for one that is not known, or behind which nothing runs. */
export type StackEffects = (op: LoweredInstr) => StackEffect | undefined;

/** The effects in `mod`. */
export function stackEffects(mod: PhysicalModuleStorage<NeutralInstr> | PackedStorage): StackEffects {
  const types = indexPhysicalTypes(mod.types).entries.map(({ definition }) => definition);
  const imported = mod.imports.flatMap(({ desc }) => (desc.kind === "func" ? [desc.typeIdx] : []));
  const typeOf = (index: number) => imported[index] ?? mod.functions[index - imported.length]!.typeIdx;
  return (op) => effectOf(op, types, (target) => typeOf(physicalFunctionIndex(mod, target)));
}

/**
 * Of the instructions that this function knows, only a call, and what a block, loop or `if` holds, can throw or branch:
 * `literal-tables.ts` relies on it.
 */
function effectOf(
  op: LoweredInstr,
  types: readonly (TypeDef | undefined)[],
  typeOf: (target: FuncHandle) => number,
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
      const definition = types[op.type];
      const type = definition?.kind === "sub" ? definition.type : definition;
      return type?.kind === "struct" ? [type.fields.length, 1] : undefined;
    }
    case "if":
    case "block":
    case "loop":
      return op.blockType.kind === "type" ? undefined : [op.op === "if" ? 1 : 0, op.blockType.kind === "val" ? 1 : 0];
    case "call": {
      const definition = types[typeOf(op.funcIdx)];
      return definition?.kind === "func" ? [definition.params.length, definition.results.length] : undefined;
    }
    case "function.call": {
      const definition = types[op.type];
      return definition?.kind === "func" ? [definition.params.length + 1, definition.results.length] : undefined;
    }
    default: {
      const signature = numericSignature(op.op);
      return signature && [signature.params.length, 1];
    }
  }
}
