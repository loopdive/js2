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
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type Packed, packFunction } from "../../../wasm/physical/packed-code.js";
import { descriptorStoreKey, isPayloadStore, literalName } from "./literal-property-key.js";
import type { ModuleFieldStorage } from "./module-field-storage.js";

type Module = Packed<PhysicalModuleStorage<NeutralInstr>>;

/** A comparison of a field with an object: the rows that load the payload, and the value once more where it is a miss. */
export interface FieldComparison {
  readonly slot: number;
  readonly payload: number;
  readonly fallback: number;
}

/** Holds the objects of `comparisons` in globals of their own. `checked`: a cell is never null. It adds to `mod`. */
export function moduleObjects(
  mod: Module,
  plan: ModuleFieldStorage,
  storage: number,
  checked: boolean,
  comparisons: readonly FieldComparison[],
) {
  const { object, propEntry, vector } = plan;
  const type = nullableRef(object);
  const nil = objectNull(object);
  const value = recordGet(propEntry, PROP_ENTRY_FIELD.value);
  const names = new Set<string>();
  const bindings = new Map<number, number>();
  const misses = new Map<number, NeutralInstr[]>();
  const payloads = new Set(comparisons.map(({ payload }) => payload));
  const globals = mod.globals as GlobalDef<NeutralInstr>[];

  for (const [slot, field] of plan.fields.entries()) {
    const compared = comparisons.filter((comparison) => comparison.slot === slot);
    if (!checked || !compared.length) continue;
    const name = literalName(globals[field.key], plan);
    if (name === undefined) continue;
    names.add(name);
    // Primitives and invalidated projections can still hit the descriptor.
    // Only its null sentinel asks the original binder to resolve the read.
    const live = [globalGet(vector), recordGet(storage, slot), value];
    for (const { fallback } of compared) misses.set(fallback, live);
    bindings.set(slot, globals.length);
    globals.push({ name: "moduleObject" + slot, mutable: true, type, init: [nil] });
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
  const append = (fn: WasmFunction<NeutralInstr>) => mod.functions.push(packFunction(mod.code, fn)) - 1;
  function barrier(row: number) {
    if (!bindings.size || !isPayloadStore(mod.code, row, propEntry)) return;
    const name = descriptorStoreKey(mod, mod.code.shallow(row), plan);
    if (name !== undefined && !names.has(name)) return;
    if (!writer) {
      mod.types.push({ kind: "func", params: [nullableRef(propEntry)], results: [] });
      const retire = append({
        name: "__retire_module_alias",
        typeIdx: storage + 1,
        exported: false,
        locals: [],
        body: invalidate,
      });
      mod.types.push({ kind: "func", params: [nullableRef(propEntry), { kind: "anyref" }], results: [] });
      const funcIdx = append({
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
      writer = { op: "call", funcIdx };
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
  /** The object that the load of a payload in a row answers. */
  function read(slot: number, payload: number) {
    const index = bindings.get(slot);
    return index !== undefined && payloads.has(payload) ? globalGet(index) : undefined;
  }
  return { update, barrier, read, misses, active: bindings.size > 0 };
}
