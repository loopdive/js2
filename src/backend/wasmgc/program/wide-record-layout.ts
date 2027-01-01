// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448, #9685) The types of a wide record: a shape shared by all objects that got the same keys in the same order, a
// field for each of the keys that the program names most (`wide-record-fixed-fields.ts`), and one array for the other
// values, which grows with them (`wide-record-values.ts`).
import {
  i32Const as n,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
  increment,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { StructTypeDef, TypeDef } from "../../../wasm/model/module-records.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";

const i32 = { kind: "i32" } as const;
const anyref = { kind: "anyref" } as const;

export interface ExpectedField {
  readonly kind: "i32" | "f64";
  readonly read: number;
  readonly write: number;
}

export interface WideLayout extends NativeReceiverSlots {
  readonly shape: number;
  /** An array of shapes: the keys of one shape by their hashes. */
  readonly shapes: number;
  /** Separate arrays of values and row keys share this anyref array type. */
  readonly values: number;
  readonly record: number;
  /** Where a key was found last (`wide-record-places.ts`). */
  readonly place: number;
  /** What a run of assignments does to a new record (`wide-record-fills.ts`). */
  readonly fill: number;
  /** The record's own fields follow those of the ordinary object. The optional side table comes after the fixed fields. */
  readonly shapeField: number;
  readonly valuesField: number;
  readonly fixedField: number;
  readonly countReads: boolean;
  readonly expected?: ReadonlyMap<number, ExpectedField>;
  /** The functions that load and store a value by its slot. */
  readonly load: number;
  readonly store: number;
}

/**
 * How many keys have a field of their own. Their slots are the first ones. Any other slot is that of a row of the array.
 * Every record has all of them. #9685 has the measurements of 12 and of 18 fields.
 */
export const FIXED = 18;

/**
 * The two rows where the key was found last, the shape that an object got with the key last, and what is remembered of
 * the prototypes of arrays and of records that lack the key: a root shape for arrays and some for records, of which only
 * those fields count (`wide-record-absence.ts`).
 */
export const PLACE = { last: 0, before: 1, next: 2, array: 3, lacking: 4, hash: 5, hits: 6 } as const;

/**
 * The shape a new record has, the one that gives its first row (the last one if none does), the last one it gets, what
 * these knew of the prototypes when the fill learned them, the keys, and how often all this may still change.
 */
export const FILL = { from: 0, first: 1, to: 2, top: 3, protoSeq: 4, topSeq: 5, keys: 6, left: 7 } as const;

/** A shape is its parent and one key more. */
export const SHAPE = {
  parent: 0,
  key: 1,
  count: 2,
  /** The keys by their hashes, made at the first search. */
  table: 3,
  /** The child that was asked for last, the front of the list of children, and the next one in that list. */
  last: 4,
  first: 5,
  sibling: 6,
  /** The room that objects needed whose first row this shape gives. */
  room: 7,
  /** The prototype the first object of the tree had, and what `wideAppends` remembers about it. */
  proto: 8,
  top: 9,
  protoSeq: 10,
  topSeq: 11,
  /** The keys that have a row, by their rows. */
  keys: 12,
  /** The slot of the key, and how many keys have a row. */
  slot: 13,
  rows: 14,
  /** Canonical hash of key, usable for both strings and symbols. */
  hash: 15,
  /** The optional terminal prototype above top and its insertion sequence. */
  tail: 16,
  tailSeq: 17,
  /** The shapes of the keys in the order they came, made when the first object is written as JSON (`wide-record-json.ts`). */
  members: 18,
  /** The key as the name of a member in JSON, a string whose type only the writer knows (`RecordOperations.jsonWriter`). */
  quoted: 19,
} as const;

const FIRST_ROOM = 4;
const NOT_ASKED = -1;

/** Whether the slot is that of a row, and of which one. */
export const hasRow = (slot: number): NeutralInstr[] => [get(slot), n(FIXED), { op: "i32.ge_u" }];
export const rowOf = (slot: number): NeutralInstr[] => [get(slot), n(FIXED), { op: "i32.sub" }];

export const hashOf = (d: WideLayout) => recordGet(d.hashedString, HASHED_STRING_HASH_FIELD);

// Keys are strings or symbols, and a record guard proves a receiver comparable.
// Locals and shared value arrays can still carry anyref. Closed eqref projection removes these casts.
export const comparable = { op: "object.as", type: COMPARABLE_OBJECT, nullable: true } as const;
export const matchesReference = (local: number): NeutralInstr[] => [get(local), comparable, { op: "object.same" }];

export const shapeOf = (d: WideLayout, owner: number): NeutralInstr[] => [
  get(owner),
  recordGet(d.record, d.shapeField),
];

/**
 * The shape, its array, the values, the record, the place of a key and a fill, whose indices the pass gives in
 * this order.
 */
export function wideTypes(d: WideLayout, object: StructTypeDef): TypeDef[] {
  const field = (name: string, type: StructTypeDef["fields"][number]["type"], mutable = false) => ({
    name,
    type,
    mutable,
  });
  const shape = nullableRef(d.shape);
  return [
    {
      kind: "struct",
      name: "$WideShape",
      final: true,
      superTypeIdx: -1,
      fields: [
        field("parent", shape),
        field("key", { kind: "eqref" }),
        field("count", i32),
        field("table", nullableRef(d.shapes), true),
        field("last", shape, true),
        field("first", shape, true),
        field("sibling", shape, true),
        field("room", i32, true),
        field("proto", nullableRef(d.object)),
        field("top", nullableRef(d.object), true),
        field("protoSeq", i32, true),
        field("topSeq", i32, true),
        field("keys", nullableRef(d.values)),
        field("slot", i32),
        field("rows", i32),
        field("hash", i32),
        field("tail", nullableRef(d.object), true),
        field("tailSeq", i32, true),
        field("members", nullableRef(d.shapes), true),
        field("quoted", { kind: "eqref" }, true),
      ],
    },
    { kind: "array", name: "$WideShapes", element: shape, mutable: true },
    { kind: "array", name: "$WideValues", element: anyref, mutable: true },
    {
      kind: "struct",
      name: "$WideRecord",
      final: true,
      superTypeIdx: d.object,
      fields: [
        ...object.fields,
        field("shape", shape, true),
        field("values", nullableRef(d.values), true),
        ...Array.from({ length: FIXED }, (_, i) =>
          field("fixed" + i, { kind: d.expected?.get(i)?.kind ?? "anyref" }, true),
        ),
        ...(d.expected ? [field("moved", nullableRef(d.values), true)] : []),
      ],
    },
    {
      kind: "struct",
      name: "$WidePlace",
      final: true,
      superTypeIdx: -1,
      fields: [
        field("last", i32, true),
        field("before", i32, true),
        field("next", shape, true),
        field("array", shape, true),
        field("lacking", nullableRef(d.shapes), true),
        field("hash", i32),
        ...(d.countReads ? [field("hits", { kind: "f64" }, true)] : []),
      ],
    },
    {
      kind: "struct",
      name: "$WideFill",
      final: true,
      superTypeIdx: -1,
      fields: [
        field("from", shape, true),
        field("first", shape, true),
        field("to", shape, true),
        field("top", nullableRef(d.object), true),
        field("protoSeq", i32, true),
        field("topSeq", i32, true),
        // Literals have the type of every text, not that of a hashed one.
        field("keys", nullableRef(d.values)),
        field("left", i32, true),
      ],
    },
  ];
}

/** The shape without keys of the objects with one prototype. */
export const rootShape = (d: WideLayout, sibling: NeutralInstr, proto: NeutralInstr): NeutralInstr[] =>
  newShape(d, {
    parent: objectNull(d.shape),
    key: objectNull(d.hashedString),
    hash: n(0),
    count: [n(0)],
    sibling: [sibling],
    proto: [proto],
    keys: [n(0), { op: "sequence.new_default", type: d.values }],
    slot: [n(0)],
    rows: [n(0)],
  });

/** The shape of `parent` with one key more, which gets `slot`. The local `keys` is free to use. */
export function childShape(
  d: WideLayout,
  parent: number,
  key: number,
  hash: number,
  slot: number,
  keys: number,
): NeutralInstr[] {
  const ofParent = (field: keyof typeof SHAPE): NeutralInstr[] => [get(parent), recordGet(d.shape, SHAPE[field])];
  const rows: NeutralInstr[] = [...ofParent("rows"), ...hasRow(slot), { op: "i32.add" }];
  const withKey: NeutralInstr[] = [
    ...rows,
    { op: "sequence.new_default", type: d.values },
    tee(keys),
    n(0),
    ...ofParent("keys"),
    n(0),
    ...ofParent("rows"),
    { op: "sequence.copy", to: d.values, from: d.values },
    get(keys),
    ...rowOf(slot),
    get(key),
    { op: "sequence.set", type: d.values },
  ];
  return [
    ...hasRow(slot),
    ifEmpty<NeutralInstr>(withKey, [...ofParent("keys"), set(keys)]),
    ...newShape(d, {
      parent: get(parent),
      key: get(key),
      hash: get(hash),
      count: [...ofParent("count"), n(1), { op: "i32.add" }],
      sibling: ofParent("first"),
      proto: ofParent("proto"),
      keys: [get(keys)],
      slot: [get(slot)],
      rows,
    }),
  ];
}

function newShape(
  d: WideLayout,
  own: { parent: NeutralInstr; key: NeutralInstr; hash: NeutralInstr } & Record<
    "count" | "sibling" | "proto" | "keys" | "slot" | "rows",
    readonly NeutralInstr[]
  >,
): NeutralInstr[] {
  return [
    own.parent,
    own.key,
    comparable,
    ...own.count,
    objectNull(d.shapes),
    objectNull(d.shape),
    objectNull(d.shape),
    ...own.sibling,
    n(FIRST_ROOM),
    ...own.proto,
    objectNull(d.object),
    n(NOT_ASKED),
    n(NOT_ASKED),
    ...own.keys,
    ...own.slot,
    ...own.rows,
    own.hash,
    objectNull(d.object),
    n(NOT_ASKED),
    objectNull(d.shapes),
    objectNull(COMPARABLE_OBJECT),
    { op: "record.new", type: d.shape },
  ];
}

interface HashedKeys {
  readonly table: number;
  readonly cursor: number;
  readonly mask: number;
  readonly probe: number;
}

/**
 * Makes a table of `type` in `at.table`, at most half full, with one entry for each key of the shape at the place its hash
 * gives. `entry` makes the entry of the key in `at.cursor`.
 */
export function hashKeys(
  d: WideLayout,
  shape: readonly NeutralInstr[],
  type: number,
  at: HashedKeys,
  entry: readonly NeutralInstr[],
): NeutralInstr[] {
  const count: NeutralInstr[] = [get(at.cursor), recordGet(d.shape, SHAPE.count)];
  return [
    ...shape,
    set(at.cursor),
    n(16),
    set(at.mask),
    ...whileLoopInstrs<NeutralInstr>([
      get(at.mask),
      ...count,
      n(1),
      { op: "i32.shl" },
      { op: "i32.ge_u" },
      { op: "br_if", depth: 1 },
      get(at.mask),
      n(1),
      { op: "i32.shl" },
      set(at.mask),
    ]),
    get(at.mask),
    { op: "sequence.new_default", type },
    set(at.table),
    ...increment(at.mask, -1),
    ...whileLoopInstrs<NeutralInstr>([
      ...count,
      { op: "i32.eqz" },
      { op: "br_if", depth: 1 },
      get(at.cursor),
      recordGet(d.shape, SHAPE.hash),
      get(at.mask),
      { op: "i32.and" },
      set(at.probe),
      ...findVacantPropertySlot(type, at.table, at.probe, get(at.mask)),
      get(at.table),
      get(at.probe),
      ...entry,
      { op: "sequence.set", type },
      get(at.cursor),
      recordGet(d.shape, SHAPE.parent),
      set(at.cursor),
    ]),
  ];
}
