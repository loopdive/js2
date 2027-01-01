// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10827) Object literals at one place of a program get property tables that differ in their values alone. The writer of
 * plain data (`json-plain-bodies.ts`) keeps what it learned about such a table, its members in their order with their
 * quoted names, and writes the next object from that. It keeps no value of an object, only keys.
 */
import type { TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  block,
  counterLoopInstrs,
  eqz,
  globalGet,
  i32Const as n,
  i32Local,
  ifEmpty,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  miss,
  nullableRef,
  objectAs,
  objectIs,
  objectNull,
  recordGet,
} from "./emit-idioms.js";
import type { JsonWriterDefinition as Definition } from "./json-output-bodies.js";
import { closeObject, type JsonPlainOperands, limitText, memberValue, OPEN } from "./json-plain-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";
import { HASHED_STRING_HASH_FIELD } from "./string-layouts.js";

/** So many tables are kept, a power of two. Each has its place by the hash of a key and its two sizes. */
const KEPT_TABLES = 64;
/** Objects with more members are rarely built alike. */
const LARGEST_TABLE = 32;

const MEMBER = { key: 0, name: 1, place: 2 } as const;

/** The types of a member, of a table's members in their order, and of the kept tables. */
export interface JsonKnownTables {
  readonly member: TypeHandle;
  readonly table: TypeHandle;
  readonly tables: TypeHandle;
  /** The globals with the kept tables and, for each, the hash of the last object that it was not for. */
  readonly kept: number;
  readonly missed: number;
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
/** The empty array of kept tables, or that of the hashes. */
export const noKeptTables = (type: TypeHandle): NeutralInstr[] => [
  n(KEPT_TABLES),
  { op: "sequence.new_default", type },
];

const call = (funcIdx: number): NeutralInstr => ({ op: "call", funcIdx });
const ret = { op: "return" } as const;

/** The entry in local `entry` is an enumerable data property: `[] -> [i32]`. */
const isPlainEntry = (d: JsonPlainOperands, entry: number): NeutralInstr[] => [
  get(entry),
  recordGet(d.entryTypeIdx, PROP_ENTRY_FIELD.flags),
  n(flags.enumerable | flags.accessor | flags.moduleBinding | flags.tombstone),
  { op: "i32.and" },
  n(flags.enumerable),
  { op: "i32.eq" },
];

/**
 * `(object) -> table or null`: the members of the object's table, kept or learned now. Null where the writer has to look
 * at each entry itself: many members, a deleted one, a key that {@link JsonPlainOperands.quotedKey} refuses, or a property
 * that is no enumerable data property.
 */
export function buildJsonKnownTable(d: JsonPlainOperands, known: JsonKnownTables): Definition {
  const object = 0;
  const { at, locals } = localSlotTable(1, {
    map: { name: "map", type: nullableRef(d.mapTypeIdx) },
    table: { name: "table", type: nullableRef(known.table) },
    entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
    member: { name: "member", type: nullableRef(known.member) },
    name: { name: "name", type: nullableRef(d.strings.nativeStrTypeIdx) },
    count: i32Local("count"),
    capacity: i32Local("capacity"),
    cursor: i32Local("cursor"),
    hash: i32Local("hash"),
  });
  const slot: NeutralInstr[] = [get(at.hash), n(KEPT_TABLES - 1), { op: "i32.and" }];
  const objectField = (field: number): NeutralInstr[] => [get(object), recordGet(d.objectTypeIdx, field)];
  const entryField = (field: number): NeutralInstr[] => [get(at.entry), recordGet(d.entryTypeIdx, field)];
  const memberField = (field: number): NeutralInstr[] => [get(at.member), recordGet(known.member, field)];
  const none: NeutralInstr[] = [objectNull(known.table), ret];
  const entryAt = (place: readonly NeutralInstr[]): NeutralInstr[] => [
    get(at.map),
    ...place,
    { op: "sequence.get", type: d.mapTypeIdx },
    tee(at.entry),
    { op: "object.is_null" },
  ];
  const isLearned = block([
    get(at.table),
    { op: "object.is_null" },
    miss,
    n(0),
    set(at.cursor),
    get(at.table),
    { op: "sequence.length" },
    get(at.count),
    { op: "i32.ne" },
    miss,
    ...counterLoopInstrs<NeutralInstr>({
      i: at.cursor,
      bound: [get(at.count)],
      body: [
        get(at.table),
        get(at.cursor),
        { op: "sequence.get", type: known.table },
        tee(at.member),
        recordGet(known.member, MEMBER.place),
        get(at.capacity),
        { op: "i32.ge_u" },
        { op: "br_if", depth: 2 },
        ...entryAt(memberField(MEMBER.place)),
        { op: "br_if", depth: 2 },
        ...entryField(PROP_ENTRY_FIELD.key),
        ...memberField(MEMBER.key),
        { op: "object.same" },
        ...entryField(PROP_ENTRY_FIELD.seq),
        get(at.cursor),
        { op: "i32.eq" },
        { op: "i32.and" },
        ...isPlainEntry(d, at.entry),
        { op: "i32.and" },
        eqz,
        { op: "br_if", depth: 2 },
      ],
    }),
    get(at.table),
    ret,
  ]);
  return {
    locals,
    body: [
      ...objectField(OBJECT_FIELD.count),
      tee(at.count),
      n(1),
      { op: "i32.sub" },
      n(LARGEST_TABLE),
      { op: "i32.ge_u" },
      ...objectField(OBJECT_FIELD.nextSeq),
      get(at.count),
      { op: "i32.ne" },
      { op: "i32.or" },
      ...objectField(OBJECT_FIELD.tombstones),
      { op: "i32.or" },
      ifEmpty(none),
      ...objectField(OBJECT_FIELD.props),
      tee(at.map),
      { op: "sequence.length" },
      set(at.capacity),
      // The first entry of the table. There is one.
      n(-1),
      set(at.cursor),
      {
        op: "loop",
        blockType: { kind: "empty" },
        body: [...entryAt([get(at.cursor), n(1), { op: "i32.add" }, tee(at.cursor)]), { op: "br_if", depth: 0 }],
      },
      ...entryField(PROP_ENTRY_FIELD.key),
      objectIs(d.strings.hashedStrTypeIdx),
      eqz,
      ifEmpty(none),
      ...entryField(PROP_ENTRY_FIELD.key),
      objectAs(d.strings.hashedStrTypeIdx),
      recordGet(d.strings.hashedStrTypeIdx, HASHED_STRING_HASH_FIELD),
      get(at.count),
      { op: "i32.add" },
      get(at.capacity),
      { op: "i32.xor" },
      set(at.hash),
      globalGet(known.kept),
      ...slot,
      { op: "sequence.get", type: known.tables },
      set(at.table),
      isLearned,
      // Only the second object pays for what the third one saves. Objects with names of their own never do.
      globalGet(known.missed),
      ...slot,
      { op: "sequence.get", type: d.order },
      get(at.hash),
      { op: "i32.ne" },
      ifEmpty<NeutralInstr>([
        globalGet(known.missed),
        ...slot,
        get(at.hash),
        { op: "sequence.set", type: d.order },
        ...none,
      ]),
      get(at.count),
      { op: "sequence.new_default", type: known.table },
      set(at.table),
      ...scanLivePropertyEntries(
        { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
        at,
        [
          ...isPlainEntry(d, at.entry),
          ...entryField(PROP_ENTRY_FIELD.seq),
          get(at.count),
          { op: "i32.lt_u" },
          { op: "i32.and" },
          eqz,
          ifEmpty(none),
          ...entryField(PROP_ENTRY_FIELD.key),
          call(d.quotedKey),
          tee(at.name),
          { op: "object.is_null" },
          ifEmpty(none),
          get(at.table),
          ...entryField(PROP_ENTRY_FIELD.seq),
          ...entryField(PROP_ENTRY_FIELD.key),
          get(at.name),
          get(at.cursor),
          { op: "record.new", type: known.member },
          { op: "sequence.set", type: known.table },
        ],
      ),
      globalGet(known.kept),
      ...slot,
      get(at.table),
      { op: "sequence.set", type: known.tables },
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
      ...closeObject(d, out, at.separator),
    ],
  };
}
