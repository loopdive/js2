// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { indexPhysicalTypes, planPhysicalTypeSection } from "../../../wasm/physical/type-layout.js";

/**
 * Intern physical rec groups structurally. A reference within the group is relative to its start;
 * a reference to an earlier group uses that member's canonical identity. Field names, scalar brands
 * and other producer metadata have no bearing on the Wasm type. Use the same interner for both models.
 */
export function canonicalTypes(types: TypeDef[], groups: Map<string, number[]>, next: { id: number }): number[] {
  const table = indexPhysicalTypes(types);
  const ids: number[] = [];
  for (const { start, end } of planPhysicalTypeSection(table).groups) {
    const ref = (index: number) => (index >= start ? `r${index - start}` : ids[index]);
    const value = (type: ValType) =>
      type.kind === "ref" || type.kind === "ref_null" ? [type.kind, ref(type.typeIdx)] : type.kind;
    const members = table.entries.slice(start, end + 1).map(({ definition: d }) => {
      const t = d.kind === "sub" ? d.type : d;
      const parent = d.kind === "sub" ? d.superType : d.kind === "struct" ? d.superTypeIdx : null;
      const final = d.kind === "sub" ? d.final : d.kind === "struct" && d.superTypeIdx !== undefined ? !!d.final : true;
      const shape =
        t.kind === "func"
          ? [t.params.map(value), t.results.map(value)]
          : t.kind === "struct"
            ? t.fields.map((f) => [value(f.type), f.mutable])
            : [value(t.element), t.mutable];
      return [final, parent == null || parent < 0 ? null : ref(parent), t.kind, shape];
    });
    const key = JSON.stringify(members);
    let canonical = groups.get(key);
    if (!canonical) groups.set(key, (canonical = members.map(() => next.id++)));
    ids.push(...canonical);
  }
  return ids;
}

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
