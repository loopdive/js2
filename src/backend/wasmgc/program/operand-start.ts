// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncTypeDef, TypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type StackEffect, stackEffects } from "../../../wasm/physical/stack-effect.js";
import type { PackedStorage } from "../../../wasm/physical/packed-code.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";

/**
 * Where the code begins that computes the last value on the stack before `end`, of instructions from `start` on that have
 * the effect `effectAt`; undefined where the effect of one in between is not known.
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

export const sameLocal = (a: NeutralInstr | undefined, b: NeutralInstr | undefined): boolean =>
  a?.op === "local.get" && b?.op === "local.get" && a.index === b.index;

/** The key of the assignment at `call` whose receiver is the object itself. */
export type SetSites = (ops: readonly NeutralInstr[], call: number) => NeutralInstr | undefined;

/** Finds the keys of the calls (object, key, value, receiver) in `mod`. */
export function setKeys(mod: PhysicalModuleStorage<NeutralInstr>): SetSites {
  const effectOf = stackEffects(mod);
  return (ops, call) => {
    const receiver = ops[call - 1];
    if (receiver?.op !== "local.get") return;
    const value = operandStart((at) => effectOf(ops[at]!), 0, call - 1);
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
  const effectOf = stackEffects(mod);
  return (row, start) => {
    if (row === start || !code.is(row - 1, "local.get")) return;
    const receiver = code.word(row - 1, 0);
    const value = operandStart((at) => effectOf(code.shallow(at)), start, row - 1);
    if (value === undefined || value - 2 < start || !code.is(value - 2, "local.get", receiver)) return;
    const writes = (at: number) => code.is(at, "local.set", receiver) || code.is(at, "local.tee", receiver);
    for (let at = value; at < row - 1; at++)
      if (writes(at) || code.nestedIn(at).some((list) => code.some(list, writes))) return;
    return value - 1;
  };
}

/** `type` as that of the engine's Set, `(target, key, value, receiver) -> i32`, if it is one. */
export const setterType = (type: TypeDef | undefined): FuncTypeDef | undefined =>
  type?.kind === "func" &&
  type.params.length === 4 &&
  type.params.every((p) => p.kind === "anyref") &&
  type.results.length === 1 &&
  type.results[0]!.kind === "i32"
    ? type
    : undefined;
