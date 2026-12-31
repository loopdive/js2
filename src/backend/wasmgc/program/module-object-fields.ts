// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import {
  globalGet,
  globalSet,
  ifEmpty,
  localGet as get,
  objectAs,
  objectIs,
  objectNull,
  recordSet,
  nullableRef,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { descriptorStoreKeyAt, literalName } from "./literal-property-key.js";
import type { ModuleFieldStorage } from "./module-field-storage.js";

type Module = PhysicalModuleStorage<NeutralInstr>;

export function moduleObjects(mod: Module, plan: ModuleFieldStorage, storage: number, checked: boolean) {
  const { object, propEntry, vector } = plan;
  const type = nullableRef(object);
  const nil = objectNull(object);
  const value = recordGet(propEntry, PROP_ENTRY_FIELD.value);
  const names = new Set<string>();
  const bindings = new Map<number, number>();
  const misses = new WeakMap<NeutralInstr, NeutralInstr[]>();

  for (const [slot, field] of plan.fields.entries()) {
    if (!checked || !field.comparisons) continue;
    const name = literalName(mod.globals[field.key], plan);
    if (name === undefined) continue;
    names.add(name);
    // Primitives and invalidated projections can still hit the descriptor.
    // Only its null sentinel asks the original binder to resolve the read.
    const live = [globalGet(vector), recordGet(storage, slot), value];
    for (const fallback of field.comparisons.values()) misses.set(fallback, live);
    bindings.set(slot, mod.globals.length);
    mod.globals.push({ name: "moduleObject" + slot, mutable: true, type, init: [nil] });
  }
  // All generic accesses use the descriptor as before. An alias can only
  // invalidate a projected value by overwriting a live object payload.
  // Deletion and conversion to an accessor clear this same field. A
  // replacement stays on the descriptor path until the next binding.
  const invalidate: NeutralInstr[] = [];
  for (const [slot, index] of bindings)
    invalidate.push(
      get(0),
      globalGet(vector),
      recordGet(storage, slot),
      { op: "object.same" },
      ifEmpty([nil, globalSet(index)]),
    );
  let writer: NeutralInstr | undefined;
  function barrier(ops: NeutralInstr[], at: number) {
    const op = ops[at]!;
    if (!bindings.size || op.op !== "record.set" || op.type !== propEntry || op.field !== PROP_ENTRY_FIELD.value)
      return;
    const name = descriptorStoreKeyAt(mod, ops, at, plan);
    if (name !== undefined && !names.has(name)) return;
    if (!writer) {
      const retire = mod.functions.length;
      mod.types.push({ kind: "func", params: [nullableRef(propEntry)], results: [] });
      mod.functions.push({
        name: "__retire_module_alias",
        typeIdx: storage + 1,
        exported: false,
        locals: [],
        body: invalidate,
      });
      writer = { op: "call", funcIdx: mod.functions.length };
      mod.types.push({ kind: "func", params: [nullableRef(propEntry), { kind: "anyref" }], results: [] });
      mod.functions.push({
        name: "__write_module_alias",
        typeIdx: storage + 2,
        exported: false,
        locals: [],
        body: [
          get(0),
          value,
          objectIs(object),
          ifEmpty([get(0), { op: "call", funcIdx: retire }]),
          get(0),
          get(1),
          recordSet(propEntry, PROP_ENTRY_FIELD.value),
        ],
      });
    }
    return writer;
  }
  function update(slot: number, entry?: number): NeutralInstr[] {
    const index = bindings.get(slot);
    if (index === undefined) return [];
    if (entry === undefined) return [nil, globalSet(index)];
    return [
      get(entry),
      value,
      objectIs(object),
      {
        op: "if",
        blockType: { kind: "val", type },
        then: [get(entry), value, objectAs(object)],
        else: [nil],
      },
      globalSet(index),
    ];
  }
  function read(slot: number, payload: NeutralInstr | undefined) {
    const index = bindings.get(slot);
    if (index !== undefined && payload && plan.fields[slot]!.comparisons?.has(payload)) return globalGet(index);
    return;
  }
  return { update, barrier, read, misses, active: bindings.size > 0 };
}
