// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { canonicalTypes } from "../../../wasm/physical/canonical-types.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";

// (#8405) The rule is the same for every backend. The path stays: it is an entry of the backend-wasmgc layer, which
// `check-compiler-boundaries` does not let go.
export { canonicalTypes };

/** A projection may merge direct-only signatures, but must preserve a public
 * type's identity and every cast or indirect call that can observe a merge. */
export function preservesProjectedTypeIdentities(
  before: TypeDef[],
  after: TypeDef[],
  publicTypes: ReadonlySet<number>,
  addressTaken: Set<number>,
): boolean {
  const groups = new Map<string, number[]>(),
    next = { id: 0 };
  const old = canonicalTypes(before, groups, next);
  const projected = canonicalTypes(after, groups, next);
  if ([...publicTypes].some((i) => old[i] !== projected[i])) return false;

  const types = indexPhysicalTypes(before).entries;
  for (const i of addressTaken) {
    const d = types[i]!.definition;
    if (d.kind === "sub" && d.superType !== null) addressTaken.add(d.superType);
  }
  const representative = new Map<number, number>();
  const observable = new Set<number>();
  const collisions = new Set<number>();
  for (const [i, id] of projected.entries()) {
    const d = types[i]!.definition;
    if ((d.kind === "sub" ? d.type : d).kind !== "func" || addressTaken.has(i)) observable.add(id);
    const previous = representative.get(id);
    if (previous !== undefined && previous !== old[i]) collisions.add(id);
    representative.set(id, old[i]!);
  }
  return ![...collisions].some((id) => observable.has(id));
}
