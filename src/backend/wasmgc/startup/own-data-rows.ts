// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  localGet as get,
  objectAs,
  objectIs,
  recordSet,
  i32Const,
  ifEmpty,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { StructTypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { distinctTypes } from "../../../wasm/physical/canonical-types.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import { rowsOf, seek, siteAt } from "../../../wasm/physical/code-columns.js";
import { directCallMatcher } from "../../../wasm/physical/validate-module.js";
import { objectSubclasses } from "../program/receiver-field-storage.js";
import { closedFieldInterface } from "../program/closed-projection.js";
import { objectTypes } from "./object-types.js";
import { type StartedHeap, type StartedValue, startedObjectBytes, VALUE_BYTES } from "./started-heap.js";

const recordStores = seek(["record.set"]);
const fields = Symbol("startup own data");
const binding = Symbol("startup key");
const fixed = Symbol("fixed startup columns");
type Row = StructTypeDef & { [fields]?: readonly symbol[]; [fixed]?: true };
const column = (global: object) => (global as { [binding]?: symbol })[binding];

export interface RowRetirement {
  readonly target: number;
  readonly owners: ReadonlyMap<number, number>;
}

/** The receiver plan authenticates the owner of every flags writer. Check
 * the projected bodies too, before extending their common invalidator. */
function coveredWrites(mod: PhysicalModuleStorage<NeutralInstr>, entry: number, plan: RowRetirement) {
  const match = directCallMatcher(mod);
  for (const [index, fn] of mod.functions.entries()) {
    const owner = plan.owners.get(index);
    for (const row of rowsOf(fn.body, recordStores)) {
      const { ops, i: at, op } = siteAt(row);
      if (op.op !== "record.set" || op.type !== entry || op.field !== PROP_ENTRY_FIELD.flags) continue;
      const base = ops[at - 2];
      if (base?.op !== "local.get" || base.index !== owner || !match(ops[at - 1], plan.target)) return false;
    }
  }
  return true;
}

/** The receiver planner has verified the table writers. Rehash keeps live
 * descriptors, deletion tombstones them and accessor conversion sets a bit.
 * Keep references to those same cells instead of copying their payloads. */
export function reserveOwnDataRow(
  module: PhysicalModuleStorage<NeutralInstr>,
  base: number,
  entry: number,
  keys: readonly number[],
  flagRetirement?: RowRetirement,
  fixedColumns = false,
) {
  const flat = closedFieldInterface(module)?.flat;
  if (!flat || module.memories.length) return;
  const parent = flat[base]?.definition;
  if (
    parent?.kind !== "struct" ||
    parent.role !== "js-object" ||
    parent.final !== false ||
    !keys.length ||
    new Set(keys).size !== keys.length ||
    keys.some((k) => module.globals[k]?.mutable !== false)
  )
    return;
  const type = flat.length;
  // The receiver plan emits this hook before every descriptor flag store,
  // always passing the owner. Never infer its identity from a function name.
  const hook = flagRetirement && module.functions[flagRetirement.target];
  const sig = hook && flat[hook.typeIdx]?.definition;
  const shared =
    flagRetirement !== undefined &&
    sig?.kind === "func" &&
    sig.params.length === 1 &&
    sig.params[0]?.kind === "anyref" &&
    !sig.results.length &&
    coveredWrites(module, entry, flagRetirement);
  const offset = parent.fields.length + Number(shared);
  // A fixed secondary row may use the same immutable key as the primary.
  // Never replace a binding the earlier reservation still needs.
  if (fixedColumns && !shared) return;
  const names = keys.map((key) => column(module.globals[key]!) ?? Symbol());
  const shape: Row = {
    kind: "struct",
    name: "$StartupOwnData",
    superTypeIdx: base,
    final: true,
    fields: [
      ...parent.fields,
      ...(shared ? [{ name: "retired", type: { kind: "i32" as const }, mutable: true }] : []),
      ...keys.map((_, i) => ({
        name: "own" + i,
        type: { kind: "ref" as const, typeIdx: entry },
        mutable: false,
      })),
    ],
    [fields]: names,
    ...(fixedColumns ? { [fixed]: true as const } : {}),
  };
  if (!distinctTypes([...module.types, shape], [base, entry, type])) return;
  for (const [i, k] of keys.entries()) {
    module.globals[k] = { ...module.globals[k]!, [binding]: names[i] } as (typeof module.globals)[number];
  }
  module.types.push(shape);
  if (!shared || !hook || flagRetirement === undefined) return { type, offset };
  // Poison just this row permanently. Rehash preserves its descriptors and
  // payload-only writes are observed directly through the original cells.
  const retired = parent.fields.length;
  module.functions[flagRetirement.target] = {
    ...hook,
    body: [
      get(0),
      objectIs(type),
      ifEmpty([get(0), objectAs(type), i32Const(1), recordSet(type, retired)]),
      ...hook.body,
    ],
  };
  return { type, offset, retired };
}

/** Allocation hint for the function that registers and instantiates a
 * constructor. The evaluated heap rechecks actual live descriptors. */
export function fixedStartupLayout(module: PhysicalModuleStorage<NeutralInstr>) {
  const shape = module.types.find((type): type is Row => type.kind === "struct" && !!(type as Row)[fixed]);
  const names = shape?.[fields];
  if (!names?.length) return;
  return (keys: readonly number[]) =>
    names.every((name) =>
      keys.some((key) => module.globals[key]?.mutable === false && column(module.globals[key]!) === name),
    );
}

/** Extend only the row already selected by the context proof. A leaf
 * predicted from another method is optional: the original required keys
 * still decide which objects qualify, and a missing leaf gets a null cell.
 * Work on a copy because training can project the same source twice. */
export function extendOwnDataRow<M extends PhysicalModuleStorage<NeutralInstr>>(
  module: M,
  base: number,
  entry: number,
  candidates: readonly number[],
) {
  const flat = indexPhysicalTypes(module.types).entries;
  const type = flat.findIndex(
    ({ definition: d }) => d.kind === "struct" && (d as Row)[fields] !== undefined && !(d as Row)[fixed],
  );
  if (type < 0) return;
  const shape = flat[type]!.definition as Row;
  const names = shape[fields]!;
  const offset = shape.fields.length - names.length;
  const position = module.types.indexOf(shape);
  if (
    position < 0 ||
    !shape.final ||
    shape.superTypeIdx !== base ||
    shape.fields.slice(offset).some((f) => f.type.kind !== "ref" || f.type.typeIdx !== entry || f.mutable)
  )
    return;
  const columns = new Map<number, number>();
  const extra: number[] = [];
  for (const key of new Set(candidates)) {
    const global = module.globals[key];
    if (global?.mutable !== false) continue;
    const name = column(global);
    const i = name === undefined ? -1 : names.indexOf(name);
    if (i >= 0) columns.set(key, offset + i);
    else {
      columns.set(key, shape.fields.length + extra.length);
      extra.push(key);
    }
  }
  if (!columns.size) return;
  const symbols = extra.map((key) => column(module.globals[key]!) ?? Symbol());
  const extended: Row = {
    ...shape,
    fields: [
      ...shape.fields,
      ...extra.map((_, i) => ({
        name: "optional" + i,
        type: { kind: "ref_null" as const, typeIdx: entry },
        mutable: false,
      })),
    ],
    [fields]: [...names, ...symbols],
  };
  const types = [...module.types];
  types[position] = extended;
  if (!distinctTypes(types, [type, base, entry])) return;
  const globals = [...module.globals];
  for (const [i, key] of extra.entries())
    globals[key] = { ...globals[key]!, [binding]: symbols[i] } as (typeof globals)[number];
  return { module: { ...module, types, globals }, type, columns };
}

/** Follow the original key globals by identity, even after global pruning or
 * renumbering. If a pass dropped a binding the guarded arm stays unreachable. */
export function startedOwnDataRows(
  module: Pick<PhysicalModuleStorage<unknown>, "types" | "globals">,
  heap: StartedHeap,
  room: number,
  types = objectTypes(module.types),
): StartedHeap | undefined {
  const flat = indexPhysicalTypes(module.types).entries;
  // Preserve the primary row's object choice and budget even when a
  // scanner reserved its own smaller layout earlier in the pipeline.
  const rows = flat.filter(({ definition: d }) => d.kind === "struct" && (d as Row)[fields] !== undefined);
  rows.sort((a, b) => Number(!!(a.definition as Row)[fixed]) - Number(!!(b.definition as Row)[fixed]));
  if (!rows.length) return;
  for (const obj of heap.objects) room -= startedObjectBytes(types.get(obj.type)!, obj.values.length);
  let current = heap;
  for (const { typeIndex } of rows) {
    const row = materializeRow(module, current, room, flat, typeIndex);
    if (!row) continue;
    current = row.heap;
    room = row.remaining;
  }
  return current === heap ? undefined : current;
}

function materializeRow(
  module: Pick<PhysicalModuleStorage<unknown>, "types" | "globals">,
  heap: StartedHeap,
  room: number,
  flat: ReturnType<typeof indexPhysicalTypes>["entries"],
  type: number,
) {
  const shape = flat[type]!.definition as Row;
  const base = shape.superTypeIdx!;
  const keys = shape[fields]!;
  const parent = flat[base]?.definition;
  if (parent?.kind !== "struct" || parent.role !== "js-object" || !shape.final) return;
  const offset = shape.fields.length - keys.length;
  const shared = offset === parent.fields.length + 1;
  if (shared) {
    const marker = shape.fields[parent.fields.length]!;
    if (marker.type.kind !== "i32" || !marker.mutable) return;
  } else if (offset !== parent.fields.length) return;
  const props = parent.fields[OBJECT_FIELD.props]?.type;
  if (props?.kind !== "ref_null") return;
  const table = flat[props.typeIdx]?.definition;
  if (table?.kind !== "array" || table.element.kind !== "ref_null") return;
  const entry = table.element.typeIdx;
  const extensions = shape.fields.slice(offset);
  const required = extensions.filter((f) => f.type.kind === "ref").length;
  if (
    !distinctTypes(module.types, [base, props.typeIdx, entry, type]) ||
    !required ||
    extensions.some(
      ({ mutable, type }, i) =>
        mutable ||
        (type.kind !== "ref" && type.kind !== "ref_null") ||
        type.typeIdx !== entry ||
        type.kind !== (i < required ? "ref" : "ref_null"),
    )
  )
    return;
  const slots = new Map<number, number>();
  for (const [index, value] of heap.globals) {
    const global = module.globals[index]!;
    const name = column(global);
    if (!name || global.mutable || value.kind !== "object") continue;
    const slot = keys.indexOf(name);
    if (slot < 0) continue;
    if (slots.has(value.object)) return;
    slots.set(value.object, slot);
  }
  const present = new Set(slots.values());
  if (present.size !== slots.size) return;
  for (let i = 0; i < required; i++) if (!present.has(i)) return;
  // An owner-scoped proof cannot cover a descriptor also installed on
  // another object. This checks property tables, excluding read-only caches.
  const sharedCells = new Set<number>();
  if (shared) {
    const owners = objectSubclasses(flat, base);
    owners.add(base);
    const seen = new Set<number>();
    for (const owner of heap.objects) {
      if (!owners.has(owner.type)) continue;
      const map = owner.values[OBJECT_FIELD.props];
      if (map?.kind !== "object") continue;
      for (const ref of heap.objects[map.object]!.values) {
        if (ref.kind !== "object") continue;
        if (seen.has(ref.object)) sharedCells.add(ref.object);
        seen.add(ref.object);
      }
    }
  }
  let changed = 0;
  const objects = heap.objects.map((obj) => {
    if (obj.type !== base) return obj;
    const map = obj.values[OBJECT_FIELD.props];
    if (map?.kind !== "object" || heap.objects[map.object]?.type !== props.typeIdx) return obj;
    const cells: StartedValue[] = [];
    let count = 0;
    for (const ref of heap.objects[map.object]!.values) {
      if (ref.kind !== "object") continue;
      const desc = heap.objects[ref.object]!;
      if (desc.type !== entry) continue;
      const key = desc.values[PROP_ENTRY_FIELD.key];
      const bits = desc.values[PROP_ENTRY_FIELD.flags];
      if (key?.kind !== "object" || bits?.kind !== "number" || Number(bits.value) & (flags.accessor | flags.tombstone))
        continue;
      const slot = slots.get(key.object);
      if (slot === undefined) continue;
      if (cells[slot] || sharedCells.has(ref.object)) return obj;
      cells[slot] = ref;
      count++;
    }
    if (count < required) return obj;
    for (let i = 0; i < required; i++) if (!cells[i]) return obj;
    for (let i = required; i < keys.length; i++) cells[i] ??= { kind: "null" };
    changed++;
    const values: StartedValue[] = [...obj.values];
    if (shared) values.push({ kind: "number", value: 0 });
    return { type, values: [...values, ...cells] };
  });
  const remaining = room - changed * (shape.fields.length - parent.fields.length) * VALUE_BYTES;
  if (changed && remaining >= 0) return { heap: { ...heap, objects }, remaining };
}
