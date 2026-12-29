// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10461) A source slot can keep an unread text. All other references need a string.
// The startup reader uses ref.test, which cannot tell structurally identical types apart.

import { i32 } from "../../../wasm/model/instruction-builders.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import { canonicalTypes } from "../../../wasm/physical/canonical-types.js";
import { indexPhysicalTypes, type PhysicalTypeTable } from "../../../wasm/physical/type-layout.js";
import { SOURCE_TEXT_SLOT } from "../resources/native-slot-carriers.js";
import { hashedLayout, type LiteralText, pendingSourceField } from "../texts/literal-texts.js";
import type { SourceGlobals } from "../texts/stored-texts.js";
import { type ConstantObjects, MAX_FIXED_LENGTH } from "./constant-objects.js";
import type { CreationOrder } from "./creation-order.js";
import { nullOf } from "./object-types.js";
import type { StartedHeap, StartedObject } from "./started-heap.js";

/** Only an unambiguous bag or an immutable pending descriptor can hold a source instead of an ordinary string. */
function sourceHolders(types: readonly TypeDef[], physical: PhysicalTypeTable): Set<number> {
  const ids = canonicalTypes(types, new Map(), { id: 0 });
  const holders = new Set<number>();
  for (const { typeIndex, definition } of physical.entries) {
    const record = definition.kind === "sub" ? definition.type : definition;
    if (record.kind !== "struct") continue;
    const field = record.fields.at(-1);
    if (!field) continue;
    const materialized =
      field.name === SOURCE_TEXT_SLOT.name &&
      field.mutable &&
      (field.type.kind === "eqref" || field.type.kind === "anyref" || field.type.kind === "externref");
    if (!materialized && !pendingSourceField(field)) continue;
    const id = ids[typeIndex]!;
    if (ids.indexOf(id) === ids.lastIndexOf(id)) holders.add(typeIndex);
  }
  return holders;
}

/** Read the complete string by code units so isolated surrogates survive. */
function sourceOf(
  { type: string, values }: StartedObject,
  { type: characters, values: units }: StartedObject,
  physical: PhysicalTypeTable,
): LiteralText | undefined {
  const [length, offset, , hash, generation, ...cache] = values;
  if (length?.kind !== "number" || length.value !== units.length || offset?.kind !== "number" || offset.value !== 0)
    return;
  if (
    hash?.kind !== "number" ||
    typeof hash.value !== "number" ||
    generation?.kind !== "number" ||
    generation.value !== 0 ||
    cache.some((value) => value.kind !== "null")
  )
    return;
  const record = physical.entries[string]?.definition;
  if (record?.kind !== "struct" || !hashedLayout(physical, string, characters)) return;
  const end = [
    i32(0),
    ...record.fields.slice(5).map((slot) => nullOf(slot.type)!),
    { op: "struct.new", typeIdx: string } as const,
  ];
  let text = "";
  for (let at = 0; at < units.length; at += 8192) {
    const chunk = units.slice(at, at + 8192);
    if (!chunk.every((unit) => unit.kind === "number")) return;
    text += String.fromCharCode(...chunk.map((unit) => Number(unit.value)));
  }
  return { text, form: { string, characters, end } };
}

/** Count source positions only. Comparing with the full edge count rejects global and ordinary aliases. */
function sourceUses(heap: StartedHeap, holders: ReadonlySet<number>): Map<number, number> {
  const kept = new Map<number, number>();
  for (const { type, values } of heap.objects) {
    if (!holders.has(type)) continue;
    const value = values.at(-1);
    if (value?.kind === "object") kept.set(value.object, (kept.get(value.object) ?? 0) + 1);
  }
  return kept;
}

/** Reserve descriptor globals before the loader's scratch globals, preserving all the loader's object IDs. */
export function startedSources(
  heap: StartedHeap,
  order: CreationOrder,
  types: readonly TypeDef[],
  uses: Uint32Array,
  constants: ConstantObjects,
): { order: CreationOrder; sources?: SourceGlobals } {
  if (!order.others.some((id) => heap.objects[id]!.values.length > MAX_FIXED_LENGTH)) return { order };
  const physical = indexPhysicalTypes(types);
  const kept = sourceUses(heap, sourceHolders(types, physical));
  const loaded = new Set(order.others);
  const first = constants.globals.length;
  const shared = [...order.shared];
  const texts: LiteralText[] = [];
  let shape: string | undefined;
  for (const [id, count] of kept) {
    if (uses[id] !== count || !loaded.has(id)) continue;
    const row = heap.objects[id]!;
    const data = row.values[2];
    if (data?.kind !== "object" || uses[data.object] !== 1 || !loaded.has(data.object)) continue;
    const units = heap.objects[data.object]!;
    if (units.values.length <= MAX_FIXED_LENGTH) continue;
    const source = sourceOf(row, units, physical);
    if (!source) continue;
    const key = JSON.stringify(source.form);
    shape ??= key;
    if (shape !== key) continue;
    constants.fromGlobal(id, first + texts.length);
    texts.push(source);
    shared.push(id);
    loaded.delete(id);
    loaded.delete(data.object);
  }
  if (!texts.length) return { order };
  return { order: { ...order, shared, others: [...loaded] }, sources: { first, texts } };
}
