// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { valuesIn } from "../../../wasm/physical/code-columns.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import type { PackedStorage } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { physicalFunctionIndex } from "../../../wasm/physical/validate-module.js";
import { canonicalTypes } from "./canonical-gc-types.js";
import type { TypedStorage } from "./closed-projection.js";

/** What the code of a module takes as values, as written. */
export const functionValues = (mod: PhysicalModuleStorage<NeutralInstr>): number[] =>
  [...mod.functions.map(({ body }) => body), ...mod.globals.map(({ init }) => init)].flatMap(valuesIn);

/** The same of a module in columns. */
export function packedFunctionValues({ code, functions, globals }: PackedStorage): Set<number> {
  const values = new Set<number>();
  for (const { list } of functions)
    code.walk(list, (row) => {
      if (code.name(row) === "function.value") values.add(code.word(row, 0));
    });
  for (const { init } of globals) for (const op of init) if (op.op === "function.value") values.add(op.function);
  return values;
}

/** The signatures of the functions that are also values, and the signatures those extend. */
function referencedSignatures(mod: TypedStorage, values: Iterable<number>): Set<number> {
  const referenced = new Set<number>();
  const add = (index: number) => referenced.add(mod.functions[physicalFunctionIndex(mod, index)]!.typeIdx);
  for (const value of values) add(value);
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
  mod: TypedStorage,
  values: Iterable<number>,
  types: TypeDef[],
  unchanged: Iterable<number> = [],
): boolean {
  const groups = new Map<string, number[]>(),
    next = { id: 0 };
  const before = canonicalTypes(mod.types, groups, next),
    after = canonicalTypes(types, groups, next);
  if ([...unchanged].some((i) => before[i] !== after[i])) return false;
  const entries = indexPhysicalTypes(mod.types).entries;
  const referenced = referencedSignatures(mod, values);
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
