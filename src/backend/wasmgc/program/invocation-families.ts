// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { FuncTypeDef, InvocationContextSlots, TypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { canonicalTypes } from "./canonical-gc-types.js";

/** The fields of the invocation context, `this`, the argument count and the extra arguments: bit n of a mask. */
export const contextFields = [0, 1, 2] as const;
export const selectedFields = (mask: number) => contextFields.filter((f) => (mask & (1 << f)) !== 0);

/** The type each field is passed as. */
export function contextCarriers(
  mod: PhysicalModuleStorage<NeutralInstr>,
  slots: InvocationContextSlots,
): readonly ValType[] {
  // Pass the extra vector as a GC reference. An indexed forward reference in an
  // earlier closure signature would otherwise change its recursive type group.
  return contextFields.map((f) => (f === 2 ? { kind: "anyref" } : mod.globals[slots.globals[f]!]!.type));
}

export const extendSignature = (sig: FuncTypeDef, mask: number, carriers: readonly ValType[]): FuncTypeDef => ({
  ...sig,
  params: [...sig.params, ...selectedFields(mask).map((f) => carriers[f]!)],
});

function extendTypes(types: readonly TypeDef[], masks: readonly number[], carriers: readonly ValType[]): TypeDef[] {
  let next = 0;
  const definition = (t: TypeDef): TypeDef => {
    if (t.kind === "rec") return { ...t, types: t.types.map(definition) };
    const mask = masks[next++]!;
    if (!mask) return t;
    if (t.kind === "func") return extendSignature(t, mask, carriers);
    if (t.kind === "sub" && t.type.kind === "func") return { ...t, type: extendSignature(t.type, mask, carriers) };
    throw new Error("non-callable type in an invocation family");
  };
  return types.map(definition);
}

/**
 * The types with the fields `needed` names added to each callable family, all as distinct as before. (#8658) An added
 * field can give a family the signature of another, which a call, a test or a typed closure would then confuse. Both
 * get the fields of both: an equal addition keeps unequal signatures unequal, so the masks stop growing once no two
 * families meet. `undefined` where a type of `fixed` would change.
 */
export function extendInvocationFamilies(
  types: readonly TypeDef[],
  needed: readonly number[],
  fixed: ReadonlySet<number>,
  carriers: readonly ValType[],
): { readonly types: readonly TypeDef[]; readonly masks: readonly number[] } | undefined {
  let masks = needed;
  for (;;) {
    if ([...fixed].some((t) => masks[t])) return;
    const extended = extendTypes(types, masks, carriers);
    const families = canonicalTypes(extended, new Map(), { id: 0 });
    const union = new Map<number, number>();
    for (const [t, family] of families.entries()) union.set(family, (union.get(family) ?? 0) | masks[t]!);
    const widened = families.map((family) => union.get(family)!);
    if (widened.every((mask, t) => mask === masks[t])) return { types: extended, masks };
    masks = widened;
  }
}
