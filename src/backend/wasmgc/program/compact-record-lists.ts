// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9991, #10078) The keys or the values of a compact record in the order of its keys, without the property table that
// listing them would make first. A shape holds no index key (`compact-record-shapes.ts`), and every field is an
// enumerable data property, so the order of the slots is the order of `Object.keys` and `Object.values`.
import {
  i32Const as n,
  localGet as get,
  localSet as set,
  nullableRef,
  recordGet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { FuncTypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { loadValue, readKey, type RecordLayout, recordSlots } from "./compact-record-storage.js";
import type { RecordField } from "./receiver-layout-bodies.js";
import { guardLiveRecord } from "./record-table-reads.js";

/** `fn` answers a sequence of what is `listed` of an object, or null (`plain-own-lists.ts`). */
export function listRecordFields(
  fn: WasmFunction<NeutralInstr>,
  { params, results: [sequence] }: FuncTypeDef,
  d: RecordLayout,
  listed: RecordField,
): WasmFunction<NeutralInstr> {
  if (sequence?.kind !== "ref_null") throw new Error("compact records: a list of own properties has no sequence");
  const elements = sequence.typeIdx;
  const owner = params.length + fn.locals.length;
  const list = owner + 1;
  const count: NeutralInstr[] = [get(owner), recordGet(d.object, O.count)];
  const fields: NeutralInstr = {
    op: "block",
    blockType: { kind: "empty" },
    body: recordSlots.flatMap((i): NeutralInstr[] => [
      ...count,
      n(i),
      { op: "i32.eq" },
      { op: "br_if", depth: 0 },
      get(list),
      n(i),
      ...(listed === "keys" ? [get(owner), ...readKey(d, i)] : loadValue(d, owner, i)),
      { op: "sequence.set", type: elements },
    ]),
  };
  return {
    ...fn,
    locals: [
      ...fn.locals,
      { name: "record", type: nullableRef(d.record) },
      { name: "listed", type: nullableRef(elements) },
    ],
    body: [
      {
        op: "block",
        blockType: { kind: "empty" },
        body: [
          ...guardLiveRecord(d, 0, owner),
          ...count,
          { op: "sequence.new_default", type: elements },
          set(list),
          fields,
          get(list),
          { op: "return" },
        ],
      },
      ...fn.body,
    ],
  };
}
