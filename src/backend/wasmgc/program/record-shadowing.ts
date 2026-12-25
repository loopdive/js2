// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  ifEmpty,
  i32Const as n,
  localGet as get,
  localTee as tee,
  recordGet as field,
  nullableRef as nullable,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { guardOrdinaryObject } from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

/** Prototypes to search. A longer way takes the ordinary Set. */
const LEVELS = 4;

/**
 * Whether the nearest prototype that has the key (parameter 1) holds it as a writable data property: then an assignment
 * creates an own property (§10.1.9.2), as it does for an absent key. The caller has proved that the record lacks it.
 */
export function shadowsData(d: NativeReceiverSlots, typeIdx: number): WasmFunction<NeutralInstr> {
  const [cursor, cell] = [3, 4];
  const no = ifEmpty([n(0), { op: "return" }]);
  const level: NeutralInstr[] = [
    get(cursor),
    field(d.object, O.proto),
    tee(cursor),
    { op: "object.is_null" },
    no,
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, cursor, no),
    get(cursor),
    { op: "object.non_null" },
    get(1),
    { op: "call", funcIdx: d.findOwn },
    tee(cell),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    ifEmpty([
      get(cell),
      field(d.propEntry, PROP_ENTRY_FIELD.flags),
      n(flags.accessor | flags.tombstone | flags.writable),
      { op: "i32.and" },
      n(flags.writable),
      { op: "i32.eq" },
      { op: "return" },
    ]),
  ];
  return {
    name: "__record_shadows_data",
    typeIdx,
    exported: false,
    locals: [
      { name: "cursor", type: nullable(d.object) },
      { name: "cell", type: nullable(d.propEntry) },
    ],
    body: [get(0), { op: "local.set", index: cursor }, ...Array.from({ length: LEVELS }, () => level).flat(), n(0)],
  };
}
