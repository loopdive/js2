// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10772) The members of a wide record for JSON.stringify (`record-json.ts`).
import {
  counterLoopInstrs,
  eqz,
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  miss,
  nullableRef,
  objectAs,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { jsonMember, jsonRecord, type JsonWriter } from "./record-json.js";
import { SHAPE, shapeOf, type WideLayout } from "./wide-record-layout.js";
import { loadWideValue } from "./wide-record-values.js";

type Fn = WasmFunction<NeutralInstr>;

const isNull = { op: "object.is_null" } as const;

/**
 * (shape): the shapes of its keys in their order. The list has one place more where one of the keys has no quoted name, so
 * that the writer must not take the record so.
 */
export function wideMembers(d: WideLayout, typeIdx: number, { quotedKey }: JsonWriter): Fn {
  const shape = 0;
  const { at, locals } = localSlotTable(1, {
    members: { name: "members", type: nullableRef(d.shapes) },
    cursor: { name: "cursor", type: nullableRef(d.shape) },
    left: i32Local("left"),
  });
  const publish = (list: readonly NeutralInstr[]): NeutralInstr[] => [
    get(shape),
    ...list,
    tee(at.members),
    recordSet(d.shape, SHAPE.members),
    get(at.members),
  ];
  // A longer or a shorter object with the same keys may have made it.
  const quoted: NeutralInstr[] = [get(at.cursor), recordGet(d.shape, SHAPE.quoted)];
  return {
    name: "__wide_members",
    typeIdx,
    exported: false,
    locals,
    body: [
      get(shape),
      tee(at.cursor),
      recordGet(d.shape, SHAPE.count),
      tee(at.left),
      { op: "sequence.new_default", type: d.shapes },
      set(at.members),
      ...whileLoopInstrs<NeutralInstr>([
        get(at.left),
        eqz,
        { op: "br_if", depth: 1 },
        ...quoted,
        isNull,
        ifEmpty<NeutralInstr>([
          get(at.cursor),
          get(at.cursor),
          recordGet(d.shape, SHAPE.key),
          { op: "call", funcIdx: quotedKey },
          recordSet(d.shape, SHAPE.quoted),
        ]),
        ...quoted,
        isNull,
        ifEmpty<NeutralInstr>([
          ...publish([
            get(shape),
            recordGet(d.shape, SHAPE.count),
            n(1),
            { op: "i32.add" },
            { op: "sequence.new_default", type: d.shapes },
          ]),
          { op: "return" },
        ]),
        ...increment(at.left, -1),
        get(at.members),
        get(at.left),
        get(at.cursor),
        { op: "sequence.set", type: d.shapes },
        get(at.cursor),
        recordGet(d.shape, SHAPE.parent),
        set(at.cursor),
      ]),
      ...publish([get(at.members)]),
    ],
  };
}

/** (output, object, depth): writes the object if it is a wide record ({@link jsonRecord}). */
export function wideJson(d: WideLayout, typeIdx: number, writer: JsonWriter, makeMembers: number): Fn {
  const { at, locals } = localSlotTable(3, {
    owner: { name: "wide", type: nullableRef(d.record) },
    members: { name: "members", type: nullableRef(d.shapes) },
    member: { name: "wideMember", type: nullableRef(d.shape) },
    index: i32Local("index"),
    slot: i32Local("slot"),
    start: i32Local("start"),
    next: i32Local("next"),
  });
  const prepare: NeutralInstr[] = [
    ...shapeOf(d, at.owner),
    recordGet(d.shape, SHAPE.members),
    tee(at.members),
    isNull,
    ifEmpty<NeutralInstr>([...shapeOf(d, at.owner), { op: "call", funcIdx: makeMembers }, set(at.members)]),
    get(at.members),
    { op: "sequence.length" },
    ...shapeOf(d, at.owner),
    recordGet(d.shape, SHAPE.count),
    { op: "i32.ne" },
    miss,
  ];
  const members = counterLoopInstrs<NeutralInstr>({
    i: at.index,
    bound: [get(at.members), { op: "sequence.length" }],
    body: [
      get(at.members),
      get(at.index),
      { op: "sequence.get", type: d.shapes },
      tee(at.member),
      recordGet(d.shape, SHAPE.slot),
      set(at.slot),
      ...jsonMember(
        writer,
        at,
        [get(at.member), recordGet(d.shape, SHAPE.quoted), objectAs(writer.nameType)],
        loadWideValue(d, at.owner, at.slot),
      ),
    ],
  });
  return { name: "__wide_json", typeIdx, exported: false, locals, body: jsonRecord(d, writer, at, prepare, members) };
}
