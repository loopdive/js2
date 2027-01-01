// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10799) The members of a compact record for JSON.stringify (`record-json.ts`). A shape holds no index key, and every field
// is an enumerable data property, so the members have the order of the slots.
import {
  block,
  eqz,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  miss,
  nullableRef,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { loadValue, quotedField, type RecordLayout, recordSlots, shapeKey } from "./compact-record-storage.js";
import { jsonMember, jsonRecord, type JsonWriter } from "./record-json.js";

const isNull = { op: "object.is_null" } as const;

/** (output, object, depth): writes the object if it is a compact record ({@link jsonRecord}). */
export function compactJson(d: RecordLayout, typeIdx: number, writer: JsonWriter): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(3, {
    owner: { name: "record", type: nullableRef(d.record) },
    shape: { name: "shape", type: nullableRef(d.shape) },
    start: i32Local("start"),
    next: i32Local("next"),
  });
  // A shape without a name for its first key has not been quoted, or it has a name that the writer's own way must see.
  const quoted = (i: number) => [get(at.shape), recordGet(d.shape, quotedField(i))];
  const quoteNames = [...recordSlots]
    .reverse()
    .flatMap((i): NeutralInstr[] => [
      get(at.shape),
      shapeKey(d, i),
      isNull,
      eqz,
      ...quoted(i),
      isNull,
      { op: "i32.and" },
      ifEmpty<NeutralInstr>([
        get(at.shape),
        get(at.shape),
        shapeKey(d, i),
        { op: "call", funcIdx: writer.quotedKey },
        recordSet(d.shape, quotedField(i)),
        ...quoted(i),
        isNull,
        { op: "br_if", depth: 2 },
      ]),
    ]);
  const prepare: NeutralInstr[] = [
    get(at.owner),
    recordGet(d.record, d.offset),
    set(at.shape),
    ...quoted(0),
    isNull,
    ifEmpty(quoteNames),
  ];
  const members = block(
    recordSlots.flatMap((i) => [
      get(at.owner),
      recordGet(d.object, O.count),
      n(i),
      { op: "i32.eq" },
      miss,
      ...jsonMember(writer, at, quoted(i), loadValue(d, at.owner, i)),
    ]),
  );
  return {
    name: "__compact_json",
    typeIdx,
    exported: false,
    locals,
    body: jsonRecord(d, writer, at, prepare, [members]),
  };
}
