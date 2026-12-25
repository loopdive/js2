// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) The storage of a wide record: a shape shared by all objects that got the same keys in the same order, and one
// array of values that grows with them.
import {
  i32Const as n,
  i32Local,
  ifEmpty,
  increment,
  localGet as get,
  localSet as set,
  localSlotTable,
  localTee as tee,
  nullableRef,
  objectNull,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "../../../runtime/wasmgc/values/ordinary-object-descriptor-common.js";
import { HASHED_STRING_HASH_FIELD } from "../../../runtime/wasmgc/values/string-layouts.js";
import type { StructTypeDef, TypeDef, WasmFunction } from "../../../wasm/model/module-records.js";
import { ANY_OBJECT, COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { objectHeader } from "./record-allocation.js";

const i32 = { kind: "i32" } as const;
const anyref = { kind: "anyref" } as const;
const eqref = { kind: "eqref" } as const;
const data = flags.writable | flags.enumerable | flags.configurable;

export interface WideLayout extends NativeReceiverSlots {
  readonly shape: number;
  /** An array of shapes: the keys of one shape by their hashes. */
  readonly shapes: number;
  readonly values: number;
  readonly record: number;
  /** The keys of one shape by their slots. */
  readonly keys: number;
  /** What a place of the code that reads or sets a key remembers (`wide-record-places.ts`), and the array of all. */
  readonly place: number;
  readonly places: number;
  /** The record's own two fields follow those of the ordinary object. */
  readonly shapeField: number;
  readonly valuesField: number;
}

/** A shape is its parent and one key more. */
export const SHAPE = {
  parent: 0,
  key: 1,
  count: 2,
  /** The keys by their hashes, made at the first search. */
  table: 3,
  /** The child that was asked for last, the newest child, and the child before this one. */
  last: 4,
  first: 5,
  sibling: 6,
  /** The room that objects which start with this shape needed. */
  room: 7,
  /** The prototype the first object of the tree had, and what `wideAppends` remembers about it. */
  proto: 8,
  top: 9,
  protoSeq: 10,
  topSeq: 11,
  /** All keys in the order of their slots. */
  keys: 12,
} as const;

const FIRST_ROOM = 4;
// One object with many keys must not make every later one large.
const MAX_ROOM = 24;
const NOT_ASKED = -1;

export const hashOf = (d: WideLayout) => recordGet(d.hashedString, HASHED_STRING_HASH_FIELD);
export const shapeOf = (d: WideLayout, owner: number): NeutralInstr[] => [
  get(owner),
  recordGet(d.record, d.shapeField),
];
const valuesOf = (d: WideLayout, owner: number): NeutralInstr[] => [get(owner), recordGet(d.record, d.valuesField)];

/** The fields of a place. All start as 0 or null. */
export const PLACE = {
  /** The two slots where the key was found last. */
  last: 0,
  before: 1,
  /** A read: the shape that lacks the key, as `top`, `protoSeq` and `topSeq` prove for its prototypes. A write: before it. */
  shape: 2,
  /** A write: the shape after it. */
  next: 3,
  top: 4,
  protoSeq: 5,
  topSeq: 6,
  /** Any other object that holds the key itself, and its property. */
  object: 7,
  entry: 8,
  /** How often `object` was another one. */
  changes: 9,
} as const;

/** The shape, its array, the values, the record, the keys, the place and all places, whose indices the pass gives in this order. */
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
        field("key", nullableRef(d.hashedString)),
        field("count", i32),
        field("table", nullableRef(d.shapes), true),
        field("last", shape, true),
        field("first", shape, true),
        field("sibling", shape),
        field("room", i32, true),
        field("proto", nullableRef(d.object)),
        field("top", nullableRef(d.object), true),
        field("protoSeq", i32, true),
        field("topSeq", i32, true),
        field("keys", nullableRef(d.keys)),
      ],
    },
    { kind: "array", name: "$WideShapes", element: shape, mutable: true },
    { kind: "array", name: "$WideValues", element: anyref, mutable: true },
    {
      kind: "struct",
      name: "$WideRecord",
      final: true,
      superTypeIdx: d.object,
      fields: [...object.fields, field("shape", shape, true), field("values", nullableRef(d.values), true)],
    },
    { kind: "array", name: "$WideKeys", element: nullableRef(d.hashedString), mutable: true },
    {
      kind: "struct",
      name: "$WidePlace",
      final: true,
      superTypeIdx: -1,
      fields: [
        field("last", i32, true),
        field("before", i32, true),
        field("shape", shape, true),
        field("next", shape, true),
        field("top", nullableRef(d.object), true),
        field("protoSeq", i32, true),
        field("topSeq", i32, true),
        field("object", eqref, true),
        field("entry", nullableRef(d.propEntry), true),
        field("changes", i32, true),
      ],
    },
    { kind: "array", name: "$WidePlaces", element: nullableRef(d.place), mutable: true },
  ];
}

/** A place that remembers nothing yet. */
export const newPlace = (d: WideLayout): NeutralInstr[] => [
  n(0),
  n(0),
  objectNull(d.shape),
  objectNull(d.shape),
  objectNull(d.object),
  n(0),
  n(0),
  objectNull(COMPARABLE_OBJECT),
  objectNull(d.propEntry),
  n(0),
  { op: "record.new", type: d.place },
];

/** The shape without keys of the objects with one prototype. */
export const rootShape = (d: WideLayout, sibling: NeutralInstr, proto: NeutralInstr): NeutralInstr[] =>
  newShape(d, {
    parent: objectNull(d.shape),
    key: objectNull(d.hashedString),
    count: [n(0)],
    sibling: [sibling],
    proto: [proto],
    keys: [n(0), { op: "sequence.new_default", type: d.keys }],
  });

/** The shape of `parent` with one key more. The local `keys` is free to use. */
export function childShape(d: WideLayout, parent: number, key: number, keys: number): NeutralInstr[] {
  const ofParent = (field: keyof typeof SHAPE): NeutralInstr[] => [get(parent), recordGet(d.shape, SHAPE[field])];
  const count: NeutralInstr[] = [...ofParent("count"), n(1), { op: "i32.add" }];
  return [
    ...count,
    { op: "sequence.new_default", type: d.keys },
    tee(keys),
    n(0),
    ...ofParent("keys"),
    n(0),
    ...ofParent("count"),
    { op: "sequence.copy", to: d.keys, from: d.keys },
    get(keys),
    ...ofParent("count"),
    get(key),
    { op: "sequence.set", type: d.keys },
    ...newShape(d, {
      parent: get(parent),
      key: get(key),
      count,
      sibling: ofParent("first"),
      proto: ofParent("proto"),
      keys: [get(keys)],
    }),
  ];
}

function newShape(
  d: WideLayout,
  own: { parent: NeutralInstr; key: NeutralInstr } & Record<
    "count" | "sibling" | "proto" | "keys",
    readonly NeutralInstr[]
  >,
): NeutralInstr[] {
  return [
    own.parent,
    own.key,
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
      recordGet(d.shape, SHAPE.key),
      hashOf(d),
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

/** An object of the shape in the local `shape`, with one of `values` for each of its keys. */
export const allocateWideRecord = (
  d: WideLayout,
  prototype: number,
  shape: number,
  values: readonly NeutralInstr[] = [],
): NeutralInstr[] => [
  ...objectHeader(d, prototype, d.shapeField, values.length),
  get(shape),
  ...(values.length > 0
    ? [...values, { op: "sequence.new_fixed", type: d.values, length: values.length } as const]
    : [objectNull(d.values)]),
  { op: "record.new", type: d.record },
];

export const loadWideValue = (d: WideLayout, owner: number, slot: number): NeutralInstr[] => [
  ...valuesOf(d, owner),
  get(slot),
  { op: "sequence.get", type: d.values },
];

export const storeWideValue = (d: WideLayout, owner: number, slot: number, value: number): NeutralInstr[] => [
  ...valuesOf(d, owner),
  get(slot),
  get(value),
  { op: "sequence.set", type: d.values },
];

/** The record becomes an ordinary object for good. The table is published last. */
export function wideMaterializer(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(1, {
    table: { name: "table", type: nullableRef(d.propMap) },
    cursor: { name: "cursor", type: nullableRef(d.shape) },
    mask: i32Local("mask"),
    probe: i32Local("probe"),
    slot: i32Local("slot"),
  });
  const entry: NeutralInstr[] = [
    get(at.cursor),
    recordGet(d.shape, SHAPE.count),
    n(1),
    { op: "i32.sub" },
    set(at.slot),
    get(at.cursor),
    recordGet(d.shape, SHAPE.key),
    ...loadWideValue(d, 0, at.slot),
    n(data),
    get(at.slot),
    objectNull(ANY_OBJECT),
    objectNull(ANY_OBJECT),
    { op: "record.new", type: d.propEntry },
  ];
  return {
    name: "__materialize_wide_record",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...hashKeys(d, shapeOf(d, 0), d.propMap, at, entry),
      get(0),
      objectNull(d.shape),
      recordSet(d.record, d.shapeField),
      get(0),
      objectNull(d.values),
      recordSet(d.record, d.valuesField),
      get(0),
      get(at.table),
      recordSet(d.object, O.props),
      get(at.table),
    ],
  };
}

/** (record, next shape, value): the record gets the last key of the shape. */
export function wideAppend(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const [owner, next, value] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    row: { name: "row", type: nullableRef(d.values) },
    slot: i32Local("slot"),
    room: i32Local("room"),
    start: { name: "start", type: nullableRef(d.shape) },
  });
  const count: NeutralInstr[] = [get(next), recordGet(d.shape, SHAPE.count)];
  const publishRow: NeutralInstr[] = [get(owner), get(at.row), recordSet(d.record, d.valuesField)];
  // The next object that starts like this one gets the room at once.
  const rememberRoom: NeutralInstr[] = [
    get(next),
    set(at.start),
    ...whileLoopInstrs<NeutralInstr>([
      get(at.start),
      recordGet(d.shape, SHAPE.count),
      n(1),
      { op: "i32.eq" },
      { op: "br_if", depth: 1 },
      get(at.start),
      recordGet(d.shape, SHAPE.parent),
      set(at.start),
    ]),
    get(at.room),
    get(at.start),
    recordGet(d.shape, SHAPE.room),
    { op: "i32.gt_u" },
    get(at.room),
    n(MAX_ROOM),
    { op: "i32.le_u" },
    { op: "i32.and" },
    ifEmpty<NeutralInstr>([get(at.start), get(at.room), recordSet(d.shape, SHAPE.room)]),
  ];
  const grow: NeutralInstr[] = [
    get(at.slot),
    get(at.slot),
    n(1),
    { op: "i32.shr_u" },
    { op: "i32.add" },
    n(2),
    { op: "i32.add" },
    tee(at.room),
    { op: "sequence.new_default", type: d.values },
    tee(at.row),
    n(0),
    ...valuesOf(d, owner),
    n(0),
    get(at.slot),
    { op: "sequence.copy", to: d.values, from: d.values },
    ...publishRow,
    ...rememberRoom,
  ];
  return {
    name: "__wide_append",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...count,
      n(1),
      { op: "i32.sub" },
      set(at.slot),
      ...valuesOf(d, owner),
      tee(at.row),
      { op: "object.is_null" },
      ifEmpty<NeutralInstr>(
        [
          get(next),
          recordGet(d.shape, SHAPE.room),
          { op: "sequence.new_default", type: d.values },
          set(at.row),
          ...publishRow,
        ],
        [get(at.slot), get(at.row), { op: "sequence.length" }, { op: "i32.ge_u" }, ifEmpty<NeutralInstr>(grow)],
      ),
      ...storeWideValue(d, owner, at.slot, value),
      get(owner),
      get(next),
      recordSet(d.record, d.shapeField),
      get(owner),
      ...count,
      recordSet(d.object, O.count),
      get(owner),
      ...count,
      recordSet(d.object, O.nextSeq),
    ],
  };
}
