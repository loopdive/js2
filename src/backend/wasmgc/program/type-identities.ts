// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { walkInstructionDag } from "../../../wasm/model/instruction-walk.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { canonicalTypes } from "./canonical-gc-types.js";

/** The signatures of the functions that are also values, and the signatures those extend. */
function referencedSignatures(mod: PhysicalModuleStorage<NeutralInstr>): Set<number> {
  const referenced = new Set<number>();
  const add = (index: number) => referenced.add(mod.functions[physicalFunctionIndex(mod, index)]!.typeIdx);
  const visited = new WeakSet<readonly NeutralInstr[]>();
  const visit = (ops: NeutralInstr[]) =>
    walkInstructionDag(ops, (op) => op.op === "function.value" && add(op.function), visited);
  for (const fn of mod.functions) visit(fn.body);
  for (const global of mod.globals) visit(global.init);
  for (const element of mod.elements) element.funcIndices.forEach(add);
  const entries = indexPhysicalTypes(mod.types).entries;
  for (const i of referenced) {
    const d = entries[i]!.definition;
    if (d.kind === "sub" && d.superType !== null) referenced.add(d.superType);
  }
  return referenced;
}

/**
 * Whether `types`, a retyping of the module's types, keeps those apart that a cast or an indirect call can tell apart,
 * and the types in `unchanged` as they are. Distinct signatures of functions that are only called directly may
 * coalesce: no reference of either can reach such a test.
 */
export function keepsTypeIdentities(
  mod: PhysicalModuleStorage<NeutralInstr>,
  types: TypeDef[],
  unchanged: Iterable<number> = [],
): boolean {
  const groups = new Map<string, number[]>(),
    next = { id: 0 };
  const before = canonicalTypes(mod.types, groups, next),
    after = canonicalTypes(types, groups, next);
  if ([...unchanged].some((i) => before[i] !== after[i])) return false;
  const entries = indexPhysicalTypes(mod.types).entries;
  const referenced = referencedSignatures(mod);
  const observable = new Set<number>();
  const original = new Map<number, number>();
  const collisions = new Set<number>();
  for (const [i, id] of after.entries()) {
    const d = entries[i]!.definition;
    if ((d.kind === "sub" ? d.type : d).kind !== "func" || referenced.has(i)) observable.add(id);
    if (original.has(id) && original.get(id) !== before[i]) collisions.add(id);
    original.set(id, before[i]!);
  }
  return ![...collisions].some((id) => observable.has(id));
}
