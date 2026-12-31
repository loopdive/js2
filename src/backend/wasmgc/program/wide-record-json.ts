// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10772) JSON.stringify writes the members of a record from its shape and its values. The writer's own way reads the
// property table, and a record that gets one is an ordinary object from then on, also for the reads that follow. That is
// still so for a record with another prototype than %Object.prototype%, such as an instance of a class.
import {
  block,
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
  objectIs,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { NOT_PLAIN, OPEN } from "../../../runtime/wasmgc/values/json-plain-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { RecordOperations } from "./receiver-layout-bodies.js";
import { guardLiveRecord } from "./record-table-reads.js";
import { SHAPE, shapeOf, type WideLayout } from "./wide-record-layout.js";
import { loadWideValue } from "./wide-record-values.js";

type Fn = WasmFunction<NeutralInstr>;
type Writer = NonNullable<RecordOperations["jsonWriter"]>;

const isNull = { op: "object.is_null" } as const;
const ret = { op: "return" } as const;

/**
 * (shape): the shapes of its keys in their order. The list has one place more where the writer must not take the record
 * so: one of the keys has no quoted name, or the prototype is not %Object.prototype%.
 */
export function wideMembers(d: WideLayout, typeIdx: number, { quotedKey, readObjectPrototype }: Writer): Fn {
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
  const refuse: NeutralInstr[] = [
    ...publish([
      get(shape),
      recordGet(d.shape, SHAPE.count),
      n(1),
      { op: "i32.add" },
      { op: "sequence.new_default", type: d.shapes },
    ]),
    ret,
  ];
  return {
    name: "__wide_members",
    typeIdx,
    exported: false,
    locals,
    body: [
      get(shape),
      recordGet(d.shape, SHAPE.proto),
      { op: "call", funcIdx: readObjectPrototype },
      objectAs(d.object),
      { op: "object.same" },
      eqz,
      ifEmpty<NeutralInstr>(refuse),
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
        ifEmpty<NeutralInstr>(refuse),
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

/** What {@link wideJson} answers for an object that it leaves to the writer's own way. */
const OTHER = -1;

/** (output, object, depth): writes the object if it is a record, and answers as the writer of an object, or {@link OTHER}. */
export function wideJson(d: WideLayout, typeIdx: number, writer: Writer, makeMembers: number): Fn {
  const { nameType, memberName, memberValue, close } = writer;
  const [out, object, depth] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    owner: { name: "wide", type: nullableRef(d.record) },
    members: { name: "members", type: nullableRef(d.shapes) },
    member: { name: "wideMember", type: nullableRef(d.shape) },
    index: i32Local("index"),
    slot: i32Local("slot"),
    start: i32Local("start"),
    next: i32Local("next"),
  });
  return {
    name: "__wide_json",
    typeIdx,
    exported: false,
    locals,
    body: [
      block([
        ...guardLiveRecord(d, object, at.owner),
        // A record keeps its shape where it gets another prototype.
        get(at.owner),
        recordGet(d.object, O.proto),
        ...shapeOf(d, at.owner),
        recordGet(d.shape, SHAPE.proto),
        { op: "object.same" },
        eqz,
        miss,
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
        n(0),
        set(at.index),
        n(OPEN),
        set(at.next),
        ...whileLoopInstrs<NeutralInstr>([
          get(at.index),
          get(at.members),
          { op: "sequence.length" },
          { op: "i32.ge_u" },
          { op: "br_if", depth: 1 },
          get(at.members),
          get(at.index),
          { op: "sequence.get", type: d.shapes },
          set(at.member),
          get(out),
          get(at.member),
          recordGet(d.shape, SHAPE.quoted),
          objectAs(nameType),
          get(at.next),
          { op: "call", funcIdx: memberName },
          set(at.start),
          get(at.member),
          recordGet(d.shape, SHAPE.slot),
          set(at.slot),
          get(out),
          ...loadWideValue(d, at.owner, at.slot),
          get(depth),
          get(at.start),
          get(at.next),
          { op: "call", funcIdx: memberValue },
          tee(at.next),
          eqz,
          ifEmpty<NeutralInstr>([n(NOT_PLAIN), ret]),
          ...increment(at.index),
        ]),
        get(out),
        get(at.next),
        { op: "call", funcIdx: close },
        ret,
      ]),
      n(OTHER),
    ],
  };
}

/**
 * The writer of an object (`json-plain-bodies.ts`) with the way for records in front. That is a function of its own: with
 * all of it in the writer, engines no longer inline what other objects need.
 */
export function writeRecords(fn: Fn, arity: number, d: WideLayout, write: number): Fn {
  const answer = arity + fn.locals.length;
  const operands = Array.from({ length: arity }, (_, i) => get(i));
  return {
    ...fn,
    locals: [...fn.locals, i32Local("written")],
    body: [
      block([
        get(1),
        objectIs(d.record),
        eqz,
        miss,
        ...operands,
        { op: "call", funcIdx: write },
        tee(answer),
        n(OTHER),
        { op: "i32.eq" },
        miss,
        get(answer),
        ret,
      ]),
      ...fn.body,
    ],
  };
}
