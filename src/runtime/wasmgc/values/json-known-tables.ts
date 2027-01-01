// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10827) Object literals at one place of a program get property tables that differ in their values alone. The writer of
 * plain data (`json-plain-bodies.ts`) keeps what it learned about such a table, its members in their order with their
 * quoted names, and writes the next object from that. It keeps no value of an object, only keys.
 */
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  block,
  blockLoop,
  counterLoopInstrs,
  eqz,
  globalGet,
  globalSet,
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  maximum,
  minimum,
  miss,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
} from "./emit-idioms.js";
import type { JsonWriterDefinition as Definition } from "./json-output-bodies.js";
import { entryField, type JsonPlainOperands, limitText, memberValue, OPEN } from "./json-plain-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import { HASHED_STRING_HASH_FIELD, NATIVE_STR_FIELD_DATA } from "./string-layouts.js";

/** A table has its place by the hash of a key and its two sizes. Both are powers of two. */
const PLACES = 16;
/** So many tables with the same place are kept. They differ in a later key. */
const TABLES_PER_PLACE = 4;
const KEPT_TABLES = PLACES * TABLES_PER_PLACE;
/** Objects with more members are rarely built alike. */
const LARGEST_TABLE = 32;
/** Of so many objects that a place does not know, the first {@link TABLES_PER_PLACE} teach it theirs. A power of two. */
const MISSES_PER_ROUND = 1024;
/** From this count of unknown objects on, less the known ones, only one of as many is looked up. A power of two. */
const MOST_UNKNOWN = 64;
/** An unknown object counts as much as so many known ones: to look for its table in vain costs more than one of them gains. */
const UNKNOWN_WEIGHT = 3;
/** A key that shares the units of a larger text is not kept. */
const LARGEST_KEY_DATA = 1024;

const MEMBER = { key: 0, name: 1, place: 2 } as const;

/** The types of a member, of a table's members in their order, and of the kept tables. */
export interface JsonKnownTables {
  readonly member: TypeHandle;
  readonly table: TypeHandle;
  readonly tables: TypeHandle;
  /** The global with the kept tables, those of a place side by side. Behind them stands one that says that `misses` is theirs. */
  readonly kept: number;
  /** The global that counts for each place the objects that it did not know. An array of integers, as `order`. */
  readonly misses: number;
  /** The global with the {@link signOf} each kept table, so that most others are told apart without a look at them. */
  readonly signs: number;
  /** The global that counts the unknown objects ({@link MOST_UNKNOWN}). */
  readonly unknown: number;
  /** {@link buildJsonFindTable}. */
  readonly find: FuncHandle;
  /** {@link buildJsonLearnTable}. */
  readonly learn: FuncHandle;
}

export const createJsonMemberType = (nativeStrTypeIdx: TypeHandle): TypeDef => ({
  kind: "struct",
  name: "$JsonMember",
  fields: [
    { name: "key", type: { kind: "eqref" }, mutable: false },
    { name: "name", type: nullableRef(nativeStrTypeIdx), mutable: false },
    { name: "place", type: { kind: "i32" }, mutable: false },
  ],
});
const arrayOf = (name: string, element: TypeHandle) =>
  ({ kind: "array", name, element: nullableRef(element), mutable: true }) as const;
export const createJsonTableType = (member: TypeHandle): TypeDef => arrayOf("$JsonTable", member);
/** A program that begins with its start already done has no kept tables again (`role`). */
export const createJsonTablesType = (table: TypeHandle): TypeDef => ({
  ...arrayOf("$JsonTables", table),
  role: "cache",
});
const newArray = (type: TypeHandle, length: number): NeutralInstr[] => [
  n(length),
  { op: "sequence.new_default", type },
];
export const noKeptTables = (tables: TypeHandle): NeutralInstr[] => newArray(tables, KEPT_TABLES + 1);
export const noSigns = (order: TypeHandle): NeutralInstr[] => newArray(order, KEPT_TABLES);
export const noMisses = (order: TypeHandle): NeutralInstr[] => newArray(order, PLACES);

const call = (funcIdx: FuncHandle): NeutralInstr => ({ op: "call", funcIdx });
const ret = { op: "return" } as const;

/** The entry in local `entry` is an enumerable data property: `[] -> [i32]`. */
const isPlainEntry = (d: JsonPlainOperands, entry: number): NeutralInstr[] => [
  ...entryField(d, entry, "flags"),
  n(flags.enumerable | flags.accessor | flags.moduleBinding | flags.tombstone),
  { op: "i32.and" },
  n(flags.enumerable),
  { op: "i32.eq" },
];
const objectField = (d: JsonPlainOperands, object: number, field: keyof typeof OBJECT_FIELD): NeutralInstr[] => [
  get(object),
  recordGet(d.objectTypeIdx, OBJECT_FIELD[field]),
];

/**
 * `(object) -> table or null`: what {@link buildJsonFindTable} answers. Where most objects are unknown, it looks only some
 * up: names that never repeat must not pay for it.
 */
export function buildJsonKnownTable(known: JsonKnownTables): Definition {
  const object = 0;
  const { at, locals } = localSlotTable(1, {
    table: { name: "table", type: nullableRef(known.table) },
    unknown: i32Local("unknown"),
  });
  const count = (unknown: readonly NeutralInstr[]): NeutralInstr[] => [...unknown, globalSet(known.unknown)];
  const more = (by: number): NeutralInstr[] => [get(at.unknown), n(by), { op: "i32.add" }];
  const oneLess = maximum([...minimum([get(at.unknown)], [n(MOST_UNKNOWN)]), n(1), { op: "i32.sub" }], [n(0)]);
  return {
    locals,
    body: [
      globalGet(known.unknown),
      tee(at.unknown),
      n(MOST_UNKNOWN),
      { op: "i32.ge_u" },
      get(at.unknown),
      n(MOST_UNKNOWN - 1),
      { op: "i32.and" },
      n(0),
      { op: "i32.ne" },
      { op: "i32.and" },
      ifEmpty([...count(more(1)), objectNull(known.table), ret]),
      get(object),
      call(known.find),
      tee(at.table),
      { op: "object.is_null" },
      ifEmpty(count(more(UNKNOWN_WEIGHT)), [get(at.unknown), ifEmpty(count(oneLess))]),
      get(at.table),
    ],
  };
}

/** Leaves the block unless the entry at local `place` of the map has the key and the age of the member, and is plain. */
function unlessMember(
  d: JsonPlainOperands,
  known: JsonKnownTables,
  at: Readonly<Record<"map" | "capacity" | "entry" | "member" | "cursor", number>>,
  depth: number,
): NeutralInstr[] {
  const memberField = (field: number): NeutralInstr[] => [get(at.member), recordGet(known.member, field)];
  return [
    ...memberField(MEMBER.place),
    get(at.capacity),
    { op: "i32.ge_u" },
    { op: "br_if", depth },
    get(at.map),
    ...memberField(MEMBER.place),
    { op: "sequence.get", type: d.mapTypeIdx },
    tee(at.entry),
    { op: "object.is_null" },
    { op: "br_if", depth },
    ...entryField(d, at.entry, "key"),
    ...memberField(MEMBER.key),
    { op: "object.same" },
    ...entryField(d, at.entry, "seq"),
    get(at.cursor),
    { op: "i32.eq" },
    { op: "i32.and" },
    ...isPlainEntry(d, at.entry),
    { op: "i32.and" },
    eqz,
    { op: "br_if", depth },
  ];
}

/** `[] -> [i32]`: the hash of the first key of the map in local `map`, which has one, with the sizes. Returns null where it has no hash. */
function signOf(
  d: JsonPlainOperands,
  none: NeutralInstr[],
  at: Readonly<Record<"map" | "capacity" | "entry" | "count" | "cursor", number>>,
): NeutralInstr[] {
  const keyType = d.strings.hashedStrTypeIdx;
  return [
    n(-1),
    set(at.cursor),
    blockLoop<NeutralInstr>([
      get(at.map),
      get(at.cursor),
      n(1),
      { op: "i32.add" },
      tee(at.cursor),
      { op: "sequence.get", type: d.mapTypeIdx },
      tee(at.entry),
      { op: "object.is_null" },
      { op: "br_if", depth: 0 },
    ]),
    ...entryField(d, at.entry, "key"),
    objectIs(keyType),
    eqz,
    ifEmpty(none),
    ...entryField(d, at.entry, "key"),
    objectAs(keyType),
    recordGet(keyType, HASHED_STRING_HASH_FIELD),
    get(at.count),
    { op: "i32.add" },
    get(at.capacity),
    { op: "i32.xor" },
  ];
}

/**
 * `(object) -> table or null`: the members of the object's table, if it is a kept one or is learned now. Null where the
 * writer has to look at each entry itself.
 */
export function buildJsonFindTable(d: JsonPlainOperands, known: JsonKnownTables): Definition {
  const object = 0;
  const { at, locals } = localSlotTable(1, {
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    table: { name: "table", type: nullableRef(known.table) },
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    member: { name: "member", type: nullableRef(known.member) },
    count: i32Local("count"),
    capacity: i32Local("capacity"),
    cursor: i32Local("cursor"),
    sign: i32Local("sign"),
    place: i32Local("place"),
    slot: i32Local("slot"),
    misses: i32Local("misses"),
  });
  const none: NeutralInstr[] = [objectNull(known.table), ret];
  const firstSlot: NeutralInstr[] = [get(at.place), n(TABLES_PER_PLACE), { op: "i32.mul" }];
  const answerKept = block([
    globalGet(known.signs),
    get(at.slot),
    { op: "sequence.get", type: d.order },
    get(at.sign),
    { op: "i32.ne" },
    miss,
    globalGet(known.kept),
    get(at.slot),
    { op: "sequence.get", type: known.tables },
    tee(at.table),
    { op: "object.is_null" },
    miss,
    get(at.table),
    { op: "sequence.length" },
    get(at.count),
    { op: "i32.ne" },
    miss,
    n(0),
    set(at.cursor),
    ...counterLoopInstrs<NeutralInstr>({
      i: at.cursor,
      bound: [get(at.count)],
      body: [
        get(at.table),
        get(at.cursor),
        { op: "sequence.get", type: known.table },
        set(at.member),
        ...unlessMember(d, known, at, 2),
      ],
    }),
    get(at.table),
    ret,
  ]);
  return {
    locals,
    body: [
      // Without a member, with many or with one that was deleted. 0 - 1 is large without its sign.
      ...objectField(d, object, "count"),
      tee(at.count),
      n(1),
      { op: "i32.sub" },
      n(LARGEST_TABLE),
      { op: "i32.ge_u" },
      ...objectField(d, object, "nextSeq"),
      get(at.count),
      { op: "i32.ne" },
      { op: "i32.or" },
      ...objectField(d, object, "tombstones"),
      { op: "i32.or" },
      ifEmpty(none),
      ...objectField(d, object, "props"),
      tee(at.map),
      { op: "sequence.length" },
      set(at.capacity),
      ...signOf(d, none, at),
      tee(at.sign),
      n(PLACES - 1),
      { op: "i32.and" },
      set(at.place),
      ...firstSlot,
      set(at.slot),
      blockLoop<NeutralInstr>([
        answerKept,
        ...increment(at.slot),
        get(at.slot),
        n(TABLES_PER_PLACE - 1),
        { op: "i32.and" },
        { op: "br_if", depth: 0 },
      ]),
      ...forgetMisses(d, known),
      // Objects that share a place, and those with names of their own, must not pay for a new table each time.
      globalGet(known.misses),
      get(at.place),
      globalGet(known.misses),
      get(at.place),
      { op: "sequence.get", type: d.order },
      tee(at.misses),
      n(1),
      { op: "i32.add" },
      n(MISSES_PER_ROUND - 1),
      { op: "i32.and" },
      { op: "sequence.set", type: d.order },
      get(at.misses),
      n(TABLES_PER_PLACE),
      { op: "i32.ge_u" },
      ifEmpty(none),
      get(object),
      call(known.learn),
      tee(at.table),
      { op: "object.is_null" },
      ifEmpty(none),
      globalGet(known.signs),
      ...firstSlot,
      get(at.misses),
      { op: "i32.add" },
      tee(at.slot),
      get(at.sign),
      { op: "sequence.set", type: d.order },
      globalGet(known.kept),
      get(at.slot),
      get(at.table),
      { op: "sequence.set", type: known.tables },
      get(at.table),
    ],
  };
}

/** A program that begins with its start already done has no kept tables again, so the counts of then are not theirs. */
function forgetMisses(d: JsonPlainOperands, known: JsonKnownTables): NeutralInstr[] {
  const mark: NeutralInstr[] = [globalGet(known.kept), n(KEPT_TABLES)];
  return [
    ...mark,
    { op: "sequence.get", type: known.tables },
    { op: "object.is_null" },
    ifEmpty([
      ...mark,
      ...newArray(known.table, 0),
      { op: "sequence.set", type: known.tables },
      ...noMisses(d.order),
      globalSet(known.misses),
    ]),
  ];
}

/**
 * `(object) -> table or null`: the members of a table without deleted ones. Null where one is no enumerable data property
 * or has a key that {@link JsonPlainOperands.quotedKey} refuses or that is cut out of a large text, which it would keep.
 */
export function buildJsonLearnTable(d: JsonPlainOperands, known: JsonKnownTables): Definition {
  const object = 0;
  const { hashedStrTypeIdx: keyType, nativeStrTypeIdx } = d.strings;
  const { at, locals } = localSlotTable(1, {
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    table: { name: "table", type: nullableRef(known.table) },
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    name: { name: "name", type: nullableRef(nativeStrTypeIdx) },
    capacity: i32Local("capacity"),
    cursor: i32Local("cursor"),
  });
  const noneIf = (test: readonly NeutralInstr[]): NeutralInstr[] => [...test, ifEmpty([objectNull(known.table), ret])];
  const key = entryField(d, at.entry, "key");
  return {
    locals,
    body: [
      ...objectField(d, object, "props"),
      tee(at.map),
      { op: "sequence.length" },
      set(at.capacity),
      ...objectField(d, object, "count"),
      { op: "sequence.new_default", type: known.table },
      set(at.table),
      ...scanLivePropertyEntries(
        { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
        at,
        [
          ...noneIf([...isPlainEntry(d, at.entry), eqz]),
          ...noneIf([...key, objectIs(keyType), eqz]),
          ...noneIf([
            ...key,
            objectAs(keyType),
            recordGet(keyType, NATIVE_STR_FIELD_DATA),
            { op: "sequence.length" },
            n(LARGEST_KEY_DATA),
            { op: "i32.gt_u" },
          ]),
          ...noneIf([...key, call(d.quotedKey), tee(at.name), { op: "object.is_null" }]),
          get(at.table),
          ...entryField(d, at.entry, "seq"),
          ...key,
          get(at.name),
          get(at.cursor),
          { op: "record.new", type: known.member },
          { op: "sequence.set", type: known.table },
        ],
      ),
      get(at.table),
    ],
  };
}

/** `(output, object, table, depth) -> i32`: writes the object whose members `table` has, as the writer of an object. */
export function buildJsonKnownObject(d: JsonPlainOperands, known: JsonKnownTables): Definition {
  const [out, object, table, depth] = [0, 1, 2, 3];
  const { at, locals } = localSlotTable(4, {
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    member: { name: "member", type: nullableRef(known.member) },
    index: i32Local("index"),
    start: i32Local("start"),
    separator: i32Local("separator"),
    result: i32Local("result"),
  });
  return {
    locals,
    body: [
      get(object),
      recordGet(d.objectTypeIdx, OBJECT_FIELD.props),
      set(at.map),
      n(OPEN),
      set(at.separator),
      ...counterLoopInstrs<NeutralInstr>({
        i: at.index,
        bound: [get(table), { op: "sequence.length" }],
        body: [
          ...limitText(d, out, [n(0)]),
          get(out),
          get(table),
          get(at.index),
          { op: "sequence.get", type: known.table },
          tee(at.member),
          recordGet(known.member, MEMBER.name),
          get(at.separator),
          call(d.memberName),
          set(at.start),
          ...memberValue(d, { out, depth, ...at }, [
            get(at.map),
            get(at.member),
            recordGet(known.member, MEMBER.place),
            { op: "sequence.get", type: d.mapTypeIdx },
            recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.value),
          ]),
        ],
      }),
      get(out),
      get(at.separator),
      call(d.close),
    ],
  };
}
