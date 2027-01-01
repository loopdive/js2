// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10799) The members of a compact record for JSON.stringify (`record-json.ts`). A shape holds no index key, and every field
// is an enumerable data property, so the members have the order of the slots.
import {
  block,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  miss,
  nullableRef,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { loadValue, quotedField, type RecordLayout, recordSlots, shapeKey } from "./compact-record-storage.js";
import { jsonMember, jsonRecord, type JsonWriter, notPlain } from "./record-json.js";

/** (output, object, depth): writes the object if it is a compact record ({@link jsonRecord}). */
export function compactJson(d: RecordLayout, typeIdx: number, writer: JsonWriter): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(3, {
    owner: { name: "record", type: nullableRef(d.record) },
    shape: { name: "shape", type: nullableRef(d.shape) },
    name: { name: "name", type: nullableRef(writer.nameType) },
    start: i32Local("start"),
    next: i32Local("next"),
  });
  const unnamed: NeutralInstr[] = [tee(at.name), { op: "object.is_null" }];
  const members = block(
    recordSlots.flatMap((i) => [
      get(at.owner),
      recordGet(d.object, O.count),
      n(i),
      { op: "i32.eq" },
      miss,
      // The shape keeps the names that it has once quoted.
      get(at.shape),
      recordGet(d.shape, quotedField(i)),
      ...unnamed,
      ifEmpty<NeutralInstr>([
        get(at.shape),
        shapeKey(d, i),
        { op: "call", funcIdx: writer.quotedKey },
        ...unnamed,
        ifEmpty<NeutralInstr>(notPlain()),
        get(at.shape),
        get(at.name),
        recordSet(d.shape, quotedField(i)),
      ]),
      ...jsonMember(writer, at, [get(at.name)], loadValue(d, at.owner, i)),
    ]),
  );
  const prepare: NeutralInstr[] = [get(at.owner), recordGet(d.record, d.offset), set(at.shape)];
  return {
    name: "__compact_json",
    typeIdx,
    exported: false,
    locals,
    body: jsonRecord(d, writer, at, prepare, [members]),
  };
}
