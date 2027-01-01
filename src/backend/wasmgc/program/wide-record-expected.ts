// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10523) Key ranking and representation selection happen together, after packing. Only creation,
// conversion and the two by-slot helpers already exist then. Fills and named accesses use the same layout.
import { nullableRef } from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { StructTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { distinctTypes } from "../../../wasm/physical/canonical-types.js";
import type { PhysicalModuleStorage } from "../../../wasm/physical/module-reservations.js";
import { type Packed, packFunction } from "../../../wasm/physical/packed-code.js";
import { indexPhysicalTypes } from "../../../wasm/physical/type-layout.js";
import type { NativeNumberSlots } from "./number-projection.js";
import { type ExpectedField, type WideLayout, wideTypes } from "./wide-record-layout.js";
import { readExpected, writeExpected, writeMoved } from "./wide-record-markers.js";
import type { PlacedKey } from "./wide-record-places.js";
import { wideLoad, wideMaterializer, wideStore } from "./wide-record-values.js";

interface RecordStorage {
  readonly object: StructTypeDef;
  readonly expand: number;
  /** The functions that make records. */
  readonly makers: ReadonlyMap<number, (layout: WideLayout) => WasmFunction<NeutralInstr>>;
}

export function expectedFields<M extends PhysicalModuleStorage<NeutralInstr>>(
  module: Packed<M>,
  layout: WideLayout,
  storage: RecordStorage,
  keys: ReadonlyMap<number, PlacedKey>,
  fixed: ReadonlyMap<number, number>,
  numbers?: NativeNumberSlots,
): { module: Packed<M>; layout: WideLayout } {
  const expected = new Map<number, ExpectedField>();
  const spill = module.functions.length;
  for (const [key, slot] of fixed) {
    const { read, numeric } = keys.get(key)!;
    if (!read || !numeric || (numeric === "f64" && numbers?.boxNumber === undefined)) continue;
    const first = spill + 1 + 2 * expected.size;
    expected.set(slot, { kind: numeric, read: first, write: first + 1 });
  }
  const old = { module, layout };
  if (!expected.size) return old;
  const d = { ...layout, expected };
  const entries = indexPhysicalTypes(module.types).entries;
  const types = [...module.types];
  const position = types.indexOf(entries[d.record]!.definition);
  if (position < 0) return old;
  types[position] = wideTypes(d, storage.object)[3]!;
  if (!distinctTypes(types, [d.record])) return old;
  const readType = entries.length;
  const receiver = nullableRef(d.record),
    value = { kind: "anyref" } as const;
  types.push(
    { kind: "func", params: [receiver], results: [value] },
    { kind: "func", params: [receiver, value], results: [] },
  );
  const functions = [...module.functions];
  const install = (index: number, fn: WasmFunction<NeutralInstr>) => {
    functions[index] = packFunction(module.code, fn);
  };
  for (const [index, make] of storage.makers) install(index, make(d));
  install(storage.expand, wideMaterializer(d, functions[storage.expand]!.typeIdx));
  install(d.load, wideLoad(d, functions[d.load]!.typeIdx));
  install(d.store, wideStore(d, functions[d.store]!.typeIdx));
  install(spill, writeMoved(d, functions[d.store]!.typeIdx));
  let index = 0;
  for (const [slot, field] of expected) {
    install(field.read, readExpected(d, readType, slot, index, field.kind, numbers?.boxNumber));
    install(field.write, writeExpected(d, readType + 1, slot, index, field.kind, numbers, spill));
    index++;
  }
  return { module: { ...module, types, functions }, layout: d };
}
