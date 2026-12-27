// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { LoweredInstr, NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { numericSignature } from "../../../wasm/physical/numeric-signatures.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import type { TypedStorage } from "./closed-projection.js";

type Types = ReturnType<typeof indexPhysicalTypes>["entries"];
/** How many values an instruction takes from the stack and leaves there. */
export type StackEffect = readonly [taken: number, left: number];

/**
 * The effect of `op`; undefined for one that this function does not know, or behind which nothing runs. Of those it
 * knows, only a call, and what a block, loop or `if` holds, can throw or branch: `literal-tables.ts` relies on it.
 */
export function stackEffect(mod: TypedStorage, types: Types, op: LoweredInstr): StackEffect | undefined {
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
 * Where the code begins that computes the last value on the stack before `end`, of instructions from `start` on that have
 * the effect `effectAt`; undefined where one in between is none that {@link stackEffect} knows.
 */
export function operandStart(
  effectAt: (at: number) => StackEffect | undefined,
  start: number,
  end: number,
): number | undefined {
  let missing = 1;
  for (let at = end - 1; at >= start; at--) {
    const effect = effectAt(at);
    if (!effect || effect[1] > missing) return undefined;
    missing += effect[0] - effect[1];
    if (missing === 0) return at;
  }
  return undefined;
}

const sameLocal = (a: NeutralInstr | undefined, b: NeutralInstr | undefined): boolean =>
  a?.op === "local.get" && b?.op === "local.get" && a.index === b.index;

/** Finds the keys of the calls (object, key, value, receiver) in `mod` whose receiver is the object itself. */
export function setKeys(mod: PhysicalModuleStorage<NeutralInstr>) {
  const types = indexPhysicalTypes(mod.types).entries;
  return (ops: readonly NeutralInstr[], call: number): NeutralInstr | undefined => {
    const receiver = ops[call - 1];
    if (receiver?.op !== "local.get") return;
    const value = operandStart((at) => stackEffect(mod, types, ops[at]!), 0, call - 1);
    if (value === undefined || !sameLocal(ops[value - 2], receiver)) return;
    // The value can give the local another object than the one on the stack.
    let written = false;
    walkInstructionDag(ops.slice(value, call - 1), (op) => {
      written ||= (op.op === "local.set" || op.op === "local.tee") && op.index === receiver.index;
    });
    return written ? undefined : ops[value - 1];
  };
}

/** The row of the key of the call in `row`, which stands in a list that begins with the row `start`. */
export type KeyRow = (row: number, start: number) => number | undefined;

/** {@link setKeys} for code in columns. */
export function setKeyRows(mod: PackedStorage): KeyRow {
  const { code } = mod;
  const types = indexPhysicalTypes(mod.types).entries;
  return (row, start) => {
    if (row === start || !code.is(row - 1, "local.get")) return;
    const receiver = code.word(row - 1, 0);
    const value = operandStart((at) => stackEffect(mod, types, code.shallow(at)), start, row - 1);
    if (value === undefined || value - 2 < start || !code.is(value - 2, "local.get", receiver)) return;
    const writes = (at: number) => code.is(at, "local.set", receiver) || code.is(at, "local.tee", receiver);
    for (let at = value; at < row - 1; at++)
      if (writes(at) || code.nestedIn(at).some((list) => code.some(list, writes))) return;
    return value - 1;
  };
}
