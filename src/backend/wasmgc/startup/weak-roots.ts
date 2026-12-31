// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10059) Only an object in a private global that nothing can replace after startup is known to outlive
// every key. Otherwise moving the value to the key can keep it alive after its collection has died.
import { PRIVATE_NODE_FIELD } from "../../../runtime/wasmgc/values/private-element-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { BRAND_NUMBER_BITS, REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import { i32, op } from "../../../wasm/model/instruction-builders.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import { getGlobal } from "./code.js";
import type { Loaded } from "./object-loader.js";
import { isExternal, nullOf, type ObjectType } from "./object-types.js";
import type { StartedHeap } from "./started-heap.js";

/** A stable alias suffices. The input indices are the program's, before globals are renumbered. */
export function permanentObjects(heap: StartedHeap, candidates: ReadonlySet<number>): Set<number> {
  const roots = new Map<number, number>();
  for (const [global, value] of heap.globals)
    if (value.kind === "object" && candidates.has(value.object)) roots.set(global, value.object);
  for (const { desc } of heap.exports) if (desc.kind === "global") roots.delete(desc.index);
  for (const index of heap.written) roots.delete(index);
  return new Set(roots.values());
}

function referent(type: ObjectType | undefined, field: number): number | undefined {
  const t = type?.slots[field]?.type;
  return t?.kind === "ref_null" ? t.typeIdx : undefined;
}

/** An instance map may already have entries on live keys. Keep its token, even behind other private fields. */
function hasToken(heap: StartedHeap, object: number, list: number): boolean {
  let link = heap.objects[object]!.values[list];
  while (link?.kind === "object") {
    const fields = heap.objects[link.object]!.values;
    const owner = fields[PRIVATE_NODE_FIELD.key];
    if (owner?.kind === "object" && owner.object === object) return true;
    link = fields[PRIVATE_NODE_FIELD.next];
  }
  return false;
}

/** The first field of a node in [[PrivateElements]] is the class key. Its fields are a property-entry array. */
export function markWeakRoots({ heap, types, globals }: Pick<Loaded, "heap" | "types" | "globals">): Instr[] {
  const candidates = new Map<number, { type: number; list: number; node: number; table: number; entry: number }>();
  for (const { object } of globals) {
    const { type, values } = heap.objects[object]!;
    const def = types.get(type);
    if (def?.kind !== "struct") continue;
    const sizeIndex = def.slots.findIndex((slot) => slot.weakCollectionList !== undefined);
    const list = def.slots[sizeIndex]?.weakCollectionList;
    const size = values[sizeIndex],
      flags = values[OBJECT_FIELD.flags];
    if (
      list === undefined ||
      size?.kind !== "number" ||
      size.value !== 0 ||
      flags?.kind !== "number" ||
      typeof flags.value !== "number"
    )
      continue;
    const brand = flags.value & BRAND_NUMBER_BITS;
    if (brand !== REALM_BRAND.WeakMap && brand !== REALM_BRAND.WeakSet) continue;
    const node = referent(def, list);
    if (node === undefined) continue;
    const nodeType = types.get(node);
    if (
      nodeType?.kind !== "struct" ||
      nodeType.slots.length !== 3 ||
      referent(nodeType, PRIVATE_NODE_FIELD.next) !== node
    )
      continue;
    const table = referent(nodeType, PRIVATE_NODE_FIELD.fields);
    if (table === undefined || types.get(table)?.kind !== "array") continue;
    const entry = referent(types.get(table), 0);
    if (entry === undefined) continue;
    const record = types.get(entry);
    if (record?.kind !== "struct" || record.slots.length !== 6 || hasToken(heap, object, list)) continue;
    candidates.set(object, { type, list, node, table, entry });
  }
  if (!candidates.size) return [];
  const roots = permanentObjects(heap, new Set(candidates.keys()));
  const code: Instr[] = [];
  for (const { object, index, type } of globals) {
    if (!roots.delete(object)) continue;
    const d = candidates.get(object)!;
    const map: Instr[] = [
      getGlobal(index),
      ...(isExternal(type) ? [op("any.convert_extern")] : []),
      { op: "ref.cast", typeIdx: d.type },
    ];
    const fields = types.get(d.entry)!.slots;
    const value = nullOf(fields[PROP_ENTRY_FIELD.value]!.type);
    const getter = nullOf(fields[PROP_ENTRY_FIELD.get]!.type);
    const setter = nullOf(fields[PROP_ENTRY_FIELD.set]!.type);
    if (!value || !getter || !setter) continue;
    // A one-field private node, with the collection itself in place of a class. Only the empty
    // field record is used as the token. Preserve the existing list, including subclass fields.
    code.push(
      ...map,
      ...map,
      op("ref.null.eq"),
      value,
      i32(0),
      i32(0),
      getter,
      setter,
      { op: "struct.new", typeIdx: d.entry },
      { op: "array.new_fixed", typeIdx: d.table, length: 1 },
      ...map,
      { op: "struct.get", typeIdx: d.type, fieldIdx: d.list },
      { op: "struct.new", typeIdx: d.node },
      { op: "struct.set", typeIdx: d.type, fieldIdx: d.list },
    );
  }
  return code;
}
