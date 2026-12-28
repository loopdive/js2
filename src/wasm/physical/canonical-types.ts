// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ValType } from "../model/instructions.js";
import type { TypeDef } from "../model/module-records.js";
import {
  indexPhysicalTypes,
  isExtensible,
  type PhysicalTypeEntry,
  planPhysicalTypeSection,
  supertypeOf,
} from "./type-layout.js";

/**
 * Intern physical rec groups structurally. A reference within the group is relative to its start;
 * a reference to an earlier group uses that member's canonical identity. Field names, scalar brands
 * and other producer metadata have no bearing on the Wasm type. Use the same interner for both models.
 * `marks` tells types apart that a backend must not take for one another although they have one structure.
 */
export function canonicalTypes(
  types: readonly TypeDef[],
  groups: Map<string, number[]>,
  next: { id: number },
  marks: ReadonlyMap<number, string> = new Map(),
): number[] {
  const table = indexPhysicalTypes(types);
  const ids: number[] = [];
  for (const { start, end } of planPhysicalTypeSection(table).groups) {
    const ref = (index: number) => (index >= start ? `r${index - start}` : ids[index]);
    const value = (type: ValType) =>
      type.kind === "ref" || type.kind === "ref_null" ? [type.kind, ref(type.typeIdx)] : type.kind;
    const members = table.entries.slice(start, end + 1).map(({ definition: d }, member) => {
      const t = d.kind === "sub" ? d.type : d;
      const parent = supertypeOf(d);
      const shape =
        t.kind === "func"
          ? [t.params.map(value), t.results.map(value)]
          : t.kind === "struct"
            ? t.fields.map((f) => [value(f.type), f.mutable])
            : [value(t.element), t.mutable];
      return [
        !isExtensible(d),
        parent == null || parent < 0 ? null : ref(parent),
        t.kind,
        shape,
        marks.get(start + member),
      ];
    });
    const key = JSON.stringify(members);
    let canonical = groups.get(key);
    if (!canonical) groups.set(key, (canonical = members.map(() => next.id++)));
    ids.push(...canonical);
  }
  return ids;
}

/** The indices of `root`, of its subtypes, and of the types `canonical` ({@link canonicalTypes}) does not tell from them. */
export function subtypesOf(
  entries: readonly PhysicalTypeEntry[],
  canonical: readonly number[],
  root: number,
): ReadonlySet<number> {
  const ids = new Set([canonical[root]!]);
  for (const { typeIndex, definition } of entries) {
    const parent = supertypeOf(definition);
    if (parent != null && parent >= 0 && ids.has(canonical[parent]!)) ids.add(canonical[typeIndex]!);
  }
  return new Set(entries.flatMap(({ typeIndex }) => (ids.has(canonical[typeIndex]!) ? [typeIndex] : [])));
}

/** Each tested type must have a unique canonical identity within this module. */
export function distinctTypes(types: readonly TypeDef[], indices: readonly number[]): boolean {
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  return indices.every(
    (index) => ids[index] !== undefined && ids.indexOf(ids[index]!) === index && ids.lastIndexOf(ids[index]!) === index,
  );
}
