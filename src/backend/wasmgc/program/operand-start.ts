// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type StackEffects, stackEffects } from "../../../wasm/physical/stack-effect.js";
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";

/**
 * The position in `ops` where the code begins that computes the last value on the stack before the position `end`;
 * undefined where an instruction in between is none that `effectOf` knows.
 */
export function operandStart(effectOf: StackEffects, ops: readonly NeutralInstr[], end: number): number | undefined {
  let missing = 1;
  for (let i = end - 1; i >= 0; i--) {
    const effect = effectOf(ops[i]!);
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
  const effectOf = stackEffects(mod);
  return (ops, call) => {
    const receiver = ops[call - 1];
    if (receiver?.op !== "local.get") return;
    const value = operandStart(effectOf, ops, call - 1);
    if (value === undefined || !sameLocal(ops[value - 2], receiver)) return;
    // The value can give the local another object than the one on the stack.
    let written = false;
    walkInstructionDag(ops.slice(value, call - 1), (op) => {
      written ||= (op.op === "local.set" || op.op === "local.tee") && op.index === receiver.index;
    });
    return written ? undefined : ops[value - 1];
  };
}
