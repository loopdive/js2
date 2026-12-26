// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9683) An access to a named property of an array, whose literal key is neither an index nor `length`. Such a property is an
// entry of the array's table, whatever the array does with its elements.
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
import { findVacantPropertySlot, searchByIdentity } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O, PROP_ENTRY_FIELD as E } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { CLOSURE_BAG_FIELD_IDX } from "../../../runtime/wasmgc/values/closure-layouts.js";
import type { WasmFunction } from "../../../wasm/model/module-records.js";
import { type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { block } from "./wide-record-access.js";
import { hashOf, PLACE, rootShape, SHAPE, type WideLayout } from "./wide-record-layout.js";
import { unchangedPrototypes } from "./wide-record-shapes.js";

const miss = { op: "br_if", depth: 0 } as const;
const eqz = { op: "i32.eqz" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;
const and = { op: "i32.and" } as const;
const add = { op: "i32.add" } as const;
const ret = { op: "return" } as const;
const plain = flags.writable | flags.enumerable | flags.configurable;

/** The array type, and the global of %Array.prototype%. */
export interface ArraySlots {
  readonly type: number;
  readonly prototype: number;
}

const [OBJECT, KEY, VALUE, KEY_PLACE] = [0, 1, 2, 3];

const tableLocals = (d: WideLayout) => ({
  owner: { name: "tableOwner", type: nullableRef(d.object) },
  map: { name: "map", type: nullableRef(d.propMap) },
  mask: i32Local("mask"),
  slot: i32Local("tableSlot"),
  entry: { name: "entry", type: nullableRef(d.propEntry) },
});
type TableLocals = Record<keyof ReturnType<typeof tableLocals>, number>;

const loadTable = (d: WideLayout, at: TableLocals): NeutralInstr[] => [
  get(at.owner),
  recordGet(d.object, O.props),
  tee(at.map),
  isNull,
  miss,
  get(at.map),
  { op: "sequence.length" },
  n(1),
  { op: "i32.sub" },
  set(at.mask),
];
const entryKey = (d: WideLayout, at: TableLocals): NeutralInstr[] => [get(at.entry), recordGet(d.propEntry, E.key)];
const searchTable = (d: WideLayout, at: TableLocals, hit: NeutralInstr[], other?: NeutralInstr[]): NeutralInstr =>
  searchByIdentity(
    { ...at, entryType: d.propEntry, mapType: d.propMap },
    [get(KEY), objectAs(d.hashedString)],
    hit,
    other,
  );
/** Leaves unless the entry's `asked` flags are the `wanted` ones. */
const flagsAre = (d: WideLayout, at: TableLocals, asked: number, wanted: number, depth: number): NeutralInstr[] => [
  get(at.entry),
  recordGet(d.propEntry, E.flags),
  n(asked),
  and,
  n(wanted),
  { op: "i32.ne" },
  { op: "br_if", depth },
];

/** The block's end is the general operation: out of `hit`, the loop, its block and the block around them. */
const GENERAL = 3;

/** Returns the value of an own data property from the table of an object or of a function. */
export function tableKeyRead(d: WideLayout, first: number) {
  const { at, locals } = localSlotTable(first, tableLocals(d));
  const root = d.records?.closure?.root;
  const functionTable: NeutralInstr[] =
    root === undefined
      ? [{ op: "br", depth: 1 }]
      : [
          get(OBJECT),
          objectIs(root),
          eqz,
          { op: "br_if", depth: 1 },
          get(OBJECT),
          objectAs(root),
          recordGet(root, CLOSURE_BAG_FIELD_IDX),
          objectIs(d.object),
          eqz,
          { op: "br_if", depth: 1 },
          get(OBJECT),
          objectAs(root),
          recordGet(root, CLOSURE_BAG_FIELD_IDX),
          objectAs(d.object),
          set(at.owner),
        ];
  return {
    locals,
    body: block([
      get(OBJECT),
      objectIs(d.object),
      ifEmpty<NeutralInstr>([get(OBJECT), objectAs(d.object), set(at.owner)], functionTable),
      ...loadTable(d, at),
      get(KEY),
      objectAs(d.hashedString),
      hashOf(d),
      get(at.mask),
      and,
      set(at.slot),
      searchTable(d, at, [
        ...flagsAre(d, at, flags.accessor | flags.tombstone, 0, GENERAL),
        get(at.entry),
        recordGet(d.propEntry, E.value),
        ret,
      ]),
    ]),
  };
}

/** (object, key, value, place): 1 where the assignment is done, 0 where the general one has to do it. */
export function arrayKeyWriter(d: WideLayout, arrays: ArraySlots, typeIdx: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(4, {
    ...tableLocals(d),
    hash: i32Local("hash"),
    other: i32Local("other"),
    seen: { name: "seen", type: nullableRef(d.shape) },
    proto: { name: "proto", type: nullableRef(d.object) },
    top: { name: "top", type: nullableRef(d.object) },
  });
  const field = (index: number): NeutralInstr[] => [get(at.owner), recordGet(d.object, index)];
  const count = (index: number): NeutralInstr[] => [
    get(at.owner),
    ...field(index),
    n(1),
    add,
    recordSet(d.object, index),
  ];
  const store: NeutralInstr[] = [
    ...flagsAre(d, at, flags.accessor | flags.tombstone | flags.writable, flags.writable, GENERAL),
    get(at.entry),
    get(VALUE),
    recordSet(d.propEntry, E.value),
    n(1),
    ret,
  ];
  const start: NeutralInstr[] = [get(at.hash), get(at.mask), and, set(at.slot)];
  /** Leaves the search for an entry whose key can be this one in another text. */
  const surelyOther: NeutralInstr[] = [
    ...[...entryKey(d, at), objectIs(d.hashedString), eqz, { op: "br_if", depth: 2 } as const],
    ...[...entryKey(d, at), objectAs(d.hashedString), hashOf(d), tee(at.other), eqz],
    { op: "br_if", depth: 2 },
    get(at.other),
    get(at.hash),
    { op: "i32.eq" },
    { op: "br_if", depth: 2 },
  ];
  const absentIn = (object: number): NeutralInstr[] => [
    get(object),
    { op: "object.non_null" },
    get(KEY),
    { op: "call", funcIdx: d.findOwn },
    isNull,
    eqz,
    miss,
  ];
  const seq = (object: number, into: number): NeutralInstr[] => [
    get(at.seen),
    get(object),
    recordGet(d.object, O.nextSeq),
    recordSet(d.shape, into),
  ];
  /** Remembers that neither %Array.prototype% nor the object above it has the key. Leaves where one does. */
  const learn: NeutralInstr[] = [
    ...field(O.proto),
    tee(at.proto),
    globalGet(arrays.prototype),
    objectAs(d.object),
    same,
    eqz,
    miss,
    get(at.proto),
    recordGet(d.object, O.proto),
    tee(at.top),
    isNull,
    miss,
    get(at.top),
    recordGet(d.object, O.proto),
    isNull,
    eqz,
    miss,
    ...guardOrdinaryObject({ objectType: d.object, stringWrapperType: d.stringWrapper }, at.top, miss),
    ...absentIn(at.proto),
    ...absentIn(at.top),
    ...rootShape(d, objectNull(d.shape), get(at.proto)),
    set(at.seen),
    get(at.seen),
    get(at.top),
    recordSet(d.shape, SHAPE.top),
    ...seq(at.proto, SHAPE.protoSeq),
    ...seq(at.top, SHAPE.topSeq),
    get(KEY_PLACE),
    get(at.seen),
    recordSet(d.place, PLACE.array),
  ];
  const absentAbove: NeutralInstr = block([
    block([
      get(KEY_PLACE),
      recordGet(d.place, PLACE.array),
      tee(at.seen),
      isNull,
      miss,
      ...unchangedPrototypes(d, at.owner, (known) => [get(at.seen), recordGet(d.shape, SHAPE[known])]),
      { op: "br", depth: 1 },
    ]),
    // `miss` in here leaves to the general assignment, which is one block further out.
    block([...learn, { op: "br", depth: 1 }]),
    n(0),
    ret,
  ]);
  const makeRoom: NeutralInstr[] = [
    ...field(O.count),
    ...field(O.tombstones),
    add,
    n(1),
    add,
    n(10),
    { op: "i32.mul" },
    get(at.map),
    { op: "sequence.length" },
    n(7),
    { op: "i32.mul" },
    { op: "i32.ge_s" },
    ifEmpty<NeutralInstr>([
      get(at.owner),
      { op: "object.non_null" },
      { op: "call", funcIdx: d.grow },
      ...loadTable(d, at),
      ...start,
      ...findVacantPropertySlot(d.propMap, at.map, at.slot, at.mask),
    ]),
  ];
  return {
    name: "__write_array_key",
    typeIdx,
    exported: false,
    locals,
    body: [
      block([
        get(OBJECT),
        objectIs(arrays.type),
        eqz,
        miss,
        get(OBJECT),
        objectAs(arrays.type),
        set(at.owner),
        ...loadTable(d, at),
        get(KEY),
        hashOf(d),
        tee(at.hash),
        eqz,
        miss,
        ...start,
        searchTable(d, at, store, surelyOther),
        ...field(O.flags),
        n(flags.nonExtensible),
        and,
        miss,
        absentAbove,
        ...makeRoom,
        ...field(O.nextSeq),
        set(at.other),
        get(at.map),
        get(at.slot),
        ...freshOrdinaryDataEntry(d.propEntry, [get(KEY)], [get(VALUE)], plain, get(at.other)),
        { op: "sequence.set", type: d.propMap },
        ...count(O.count),
        ...count(O.nextSeq),
        n(1),
        ret,
      ]),
      n(0),
    ],
  };
}
