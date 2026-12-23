// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import {
  ifEmpty,
  i32Const as n,
  localGet as get,
  localSet as set,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import {
  maskOwnDataEntryFlags,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
} from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { field, nullable, type RecordLayout } from "./compact-record-storage.js";
import { ownOnPrototype } from "./record-prototype-lookup.js";

/** Prototypes to search. A longer way takes the ordinary Set. */
const LEVELS = 4;

/**
 * Whether the nearest prototype that has the key (parameter 1) holds it as a writable data property: then an assignment
 * creates an own property (§10.1.9.2), as it does for an absent key. The caller has proved that the record lacks it.
 */
export function shadowsData(d: RecordLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const [cursor, cell] = [3, 4];
  const level: NeutralInstr[] = [
    get(cursor),
    field(d.object, O.proto),
    set(cursor),
    ...ownOnPrototype(d, cursor, 1, cell),
    ifEmpty([...maskOwnDataEntryFlags(d.propEntry, cell, true), n(flags.writable), { op: "i32.eq" }, { op: "return" }]),
  ];
  return {
    name: "__record_shadows_data",
    typeIdx,
    exported: false,
    locals: [
      { name: "cursor", type: nullable(d.object) },
      { name: "cell", type: nullable(d.propEntry) },
    ],
    body: [get(0), set(cursor), ...Array.from({ length: LEVELS }, () => level).flat(), n(0)],
  };
}
