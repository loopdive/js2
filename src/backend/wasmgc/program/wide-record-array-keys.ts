// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9683) The assignment of a literal key to an array, where the key is neither an index nor `length`. Such a property is
// an entry of the array's table, whatever the array does with its elements.
import {
  globalGet,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
  recordSet,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import {
  freshOrdinaryDataEntry,
  guardOrdinaryObject,
} from "../../../runtime/wasmgc/values/fresh-ordinary-record-body.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as E } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { lacksRoom } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-data.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { block } from "./wide-record-access.js";
import { hashOf, PLACE, rootShape, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { rememberPrototypes, unchangedPrototypes } from "./wide-record-shapes.js";
import { entryKey, flagsAre, GENERAL, loadTable, searchTable, tableLocals } from "./wide-record-tables.js";

const miss = { op: "br_if", depth: 0 } as const;
const eqz = { op: "i32.eqz" } as const;
const isNull = { op: "object.is_null" } as const;
const and = { op: "i32.and" } as const;
const add = { op: "i32.add" } as const;
const ret = { op: "return" } as const;

/** The array type, and the global of %Array.prototype%. */
export interface ArraySlots {
  readonly type: number;
  readonly prototype: number;
}

const [OBJECT, KEY, VALUE, KEY_PLACE] = [0, 1, 2, 3];

const writerLocals = (d: WideLayout) => ({
  ...tableLocals(d),
  hash: i32Local("hash"),
  other: i32Local("other"),
  seen: { name: "seen", type: nullableRef(d.shape) },
  proto: { name: "proto", type: nullableRef(d.object) },
  top: { name: "top", type: nullableRef(d.object) },
});
type WriterLocals = Record<keyof ReturnType<typeof writerLocals>, number>;

const ownField = (d: WideLayout, at: WriterLocals, index: number): NeutralInstr[] => [
  get(at.owner),
  recordGet(d.object, index),
];

/** The slot of the table that the key's hash names. */
const firstSlot = (at: WriterLocals): NeutralInstr[] => [get(at.hash), get(at.mask), and, set(at.slot)];

/** Stores into the own entry of the key and returns. Goes on where `slot` is free and no entry has the key. */
const storeInOwnEntry = (d: WideLayout, at: WriterLocals): NeutralInstr =>
  searchTable(
    d,
    at,
    [
      ...flagsAre(d, at, flags.accessor | flags.tombstone | flags.writable, flags.writable, GENERAL),
      get(at.entry),
      get(VALUE),
      recordSet(d.propEntry, E.value),
      n(1),
      ret,
    ],
    // Leaves the search for an entry whose key can be this one in another text.
    [
      ...[...entryKey(d, at), objectIs(d.hashedString), eqz, { op: "br_if", depth: GENERAL - 1 } as const],
      ...[...entryKey(d, at), objectAs(d.hashedString), hashOf(d), tee(at.other), eqz],
      { op: "br_if", depth: GENERAL - 1 },
      ...[get(at.other), get(at.hash), { op: "i32.eq" } as const, { op: "br_if", depth: GENERAL - 1 } as const],
    ],
  );

/** Lets the key's place remember that %Array.prototype% and the object above it lack the key. Leaves where one has it. */
function learnAbsence(d: WideLayout, arrays: ArraySlots, at: WriterLocals): NeutralInstr[] {
  const parent = recordGet(d.object, O.proto);
  const absentIn = (object: number): NeutralInstr[] => [
    get(object),
    { op: "object.non_null" },
    get(KEY),
    { op: "call", funcIdx: d.findOwn },
    isNull,
    eqz,
    miss,
  ];
  return [
    ...[...ownField(d, at, O.proto), tee(at.proto)],
    ...[globalGet(arrays.prototype), objectAs(d.object), { op: "object.same" } as const, eqz, miss],
    ...[get(at.proto), parent, tee(at.top), isNull, miss],
    ...[get(at.top), parent, isNull, eqz, miss],
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, at.top, miss),
    ...absentIn(at.proto),
    ...absentIn(at.top),
    ...[...rootShape(d, objectNull(d.shape), get(at.proto)), set(at.seen)],
    ...rememberPrototypes(d, at.seen, at.proto, at.top),
    ...[get(KEY_PLACE), get(at.seen), recordSet(d.place, PLACE.array)],
  ];
}

/** Returns 0 unless neither prototype has the key. */
const provenAbsentAbove = (d: WideLayout, arrays: ArraySlots, at: WriterLocals): NeutralInstr =>
  block([
    block([
      ...[get(KEY_PLACE), recordGet(d.place, PLACE.array), tee(at.seen), isNull, miss],
      ...unchangedPrototypes(d, at.owner, (known) => [get(at.seen), recordGet(d.shape, SHAPE[known])]),
      { op: "br", depth: 1 },
    ]),
    block([...learnAbsence(d, arrays, at), { op: "br", depth: 1 }]),
    n(0),
    ret,
  ]);

/** Puts a new entry into the free `slot`, or into the one of a larger table, and returns. */
function insertEntry(d: WideLayout, at: WriterLocals): NeutralInstr[] {
  const field = (index: number) => ownField(d, at, index);
  const count = (index: number): NeutralInstr[] => [
    get(at.owner),
    ...field(index),
    n(1),
    add,
    recordSet(d.object, index),
  ];
  return [
    ...lacksRoom([...field(O.count), ...field(O.tombstones), add], [get(at.map), { op: "sequence.length" }]),
    ifEmpty<NeutralInstr>([
      get(at.owner),
      { op: "object.non_null" },
      { op: "call", funcIdx: d.grow },
      ...loadTable(d, at),
      ...firstSlot(at),
      ...findVacantPropertySlot(d.propMap, at.map, at.slot, at.mask),
    ]),
    ...[...field(O.nextSeq), set(at.other)],
    get(at.map),
    get(at.slot),
    ...freshOrdinaryDataEntry(
      d.propEntry,
      [get(KEY)],
      [get(VALUE)],
      flags.writable | flags.enumerable | flags.configurable,
      [get(at.other)],
    ),
    { op: "sequence.set", type: d.propMap },
    ...count(O.count),
    ...count(O.nextSeq),
    n(1),
    ret,
  ];
}

/** (object, key, value, place): 1 where the assignment is done, 0 where the general one has to do it. */
export function arrayKeyWriter(d: WideLayout, arrays: ArraySlots, typeIdx: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(4, writerLocals(d));
  return {
    name: "__write_array_key",
    typeIdx,
    exported: false,
    locals,
    body: [
      block([
        ...[get(OBJECT), objectIs(arrays.type), eqz, miss],
        ...[get(OBJECT), objectAs(arrays.type), set(at.owner)],
        ...loadTable(d, at),
        ...[get(KEY), hashOf(d), tee(at.hash), eqz, miss],
        ...firstSlot(at),
        storeInOwnEntry(d, at),
        ...[...ownField(d, at, O.flags), n(flags.nonExtensible), and, miss],
        provenAbsentAbove(d, arrays, at),
        ...insertEntry(d, at),
      ]),
      n(0),
    ],
  };
}
