// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448, #9685) The storage of a wide record: a shape shared by all objects that got the same keys in the same order, a
// field for each of the keys that the program names most (`wide-record-fixed-fields.ts`), and one array for the other values,
// which grows with them.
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
import { ANY_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { NativeReceiverSlots } from "./receiver-layout-bodies.js";
import { objectHeader } from "./record-allocation.js";

const i32 = { kind: "i32" } as const;
const anyref = { kind: "anyref" } as const;
const data = flags.writable | flags.enumerable | flags.configurable;

export interface WideLayout extends NativeReceiverSlots {
  readonly shape: number;
  /** An array of shapes: the keys of one shape by their hashes. */
  readonly shapes: number;
  readonly values: number;
  readonly record: number;
  /** The keys of one shape by their rows. */
  readonly keys: number;
  /** Where a key was found last (`wide-record-places.ts`). */
  readonly place: number;
  /** What a run of assignments does to a new record (`wide-record-fills.ts`). */
  readonly fill: number;
  /** The record's own fields follow those of the ordinary object. The fixed ones are the last. */
  readonly shapeField: number;
  readonly valuesField: number;
  readonly fixedField: number;
  /** The functions that load and store a value by its slot. */
  readonly load: number;
  readonly store: number;
}

/** How many keys have a field of their own. Their slots are the first ones. Any other slot is that of a row of the array. */
export const FIXED = 18;

/** The two rows where the key was found last, and the shape that an object got with the key last. */
export const PLACE = { last: 0, before: 1, next: 2, array: 3 } as const;

/**
 * The shape a new record has, the one that gives its first row (the last one if none does), the last one it gets, what these knew of the prototypes when the fill learned
 * them, the keys, and how often all this may still change.
 */
export const FILL = { from: 0, first: 1, to: 2, top: 3, protoSeq: 4, topSeq: 5, keys: 6, left: 7 } as const;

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

/** The shape, its array, the values, the record, the keys, the place of a key and a fill, whose indices the pass gives in this order. */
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
        field("slot", i32),
        field("rows", i32),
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
        ...Array.from({ length: FIXED }, (_, i) => field("fixed" + i, anyref, true)),
      ],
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
        field("next", shape, true),
        field("array", shape, true),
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
    count: [n(0)],
    sibling: [sibling],
    proto: [proto],
    keys: [n(0), { op: "sequence.new_default", type: d.keys }],
    slot: [n(0)],
    rows: [n(0)],
  });

/** The shape of `parent` with one key more, which gets `slot`. The local `keys` is free to use. */
export function childShape(d: WideLayout, parent: number, key: number, slot: number, keys: number): NeutralInstr[] {
  const ofParent = (field: keyof typeof SHAPE): NeutralInstr[] => [get(parent), recordGet(d.shape, SHAPE[field])];
  const rows: NeutralInstr[] = [...ofParent("rows"), ...hasRow(slot), { op: "i32.add" }];
  const withKey: NeutralInstr[] = [
    ...rows,
    { op: "sequence.new_default", type: d.keys },
    tee(keys),
    n(0),
    ...ofParent("keys"),
    n(0),
    ...ofParent("rows"),
    { op: "sequence.copy", to: d.keys, from: d.keys },
    get(keys),
    ...rowOf(slot),
    get(key),
    { op: "sequence.set", type: d.keys },
  ];
  return [
    ...hasRow(slot),
    ifEmpty<NeutralInstr>(withKey, [...ofParent("keys"), set(keys)]),
    ...newShape(d, {
      parent: get(parent),
      key: get(key),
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
  own: { parent: NeutralInstr; key: NeutralInstr } & Record<
    "count" | "sibling" | "proto" | "keys" | "slot" | "rows",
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
    ...own.slot,
    ...own.rows,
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

/** An object without properties that starts at the shape in `root`. */
export const allocateWideRecord = (d: WideLayout, prototype: number, root: number): NeutralInstr[] => [
  ...objectHeader(d, prototype, d.shapeField),
  get(root),
  objectNull(d.values),
  ...Array.from({ length: FIXED }, () => objectNull(ANY_OBJECT)),
  { op: "record.new", type: d.record },
];

export const loadWideValue = (d: WideLayout, owner: number, slot: number): NeutralInstr[] => [
  get(owner),
  get(slot),
  { op: "call", funcIdx: d.load },
];

export const storeWideValue = (d: WideLayout, owner: number, slot: number, value: number): NeutralInstr[] => [
  get(owner),
  get(slot),
  get(value),
  { op: "call", funcIdx: d.store },
];

export const hasRow = (slot: number): NeutralInstr[] => [get(slot), n(FIXED), { op: "i32.ge_u" }];
export const rowOf = (slot: number): NeutralInstr[] => [get(slot), n(FIXED), { op: "i32.sub" }];

export const loadRow = (d: WideLayout, owner: number, row: readonly NeutralInstr[]): NeutralInstr[] => [
  ...valuesOf(d, owner),
  ...row,
  { op: "sequence.get", type: d.values },
];

export const storeRow = (d: WideLayout, owner: number, row: readonly NeutralInstr[], value: number): NeutralInstr[] => [
  ...valuesOf(d, owner),
  ...row,
  get(value),
  { op: "sequence.set", type: d.values },
];

export const setFixed = (d: WideLayout, owner: number, fixed: number, value: NeutralInstr): NeutralInstr[] => [
  get(owner),
  value,
  recordSet(d.record, d.fixedField + fixed),
];

/** Runs `fixed` for the fixed slot in the local `slot`, and goes on behind it for any other. `fixed` must return. */
function bySlot(slot: number, fixed: (index: number) => NeutralInstr[]): NeutralInstr[] {
  const block = (body: NeutralInstr[]): NeutralInstr => ({ op: "block", blockType: { kind: "empty" }, body });
  const targets = Array.from({ length: FIXED }, (_, i) => i);
  const jump: NeutralInstr[] = [get(slot), { op: "br_table", targets, defaultDepth: FIXED }];
  return [block(targets.reduce((body, i) => [block(body), ...fixed(i), { op: "return" }], jump))];
}

/** (record, slot): the value. */
export const wideLoad = (d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> => ({
  name: "__wide_load",
  typeIdx,
  exported: false,
  locals: [],
  body: [...bySlot(1, (i) => [get(0), recordGet(d.record, d.fixedField + i)]), ...loadRow(d, 0, rowOf(1))],
});

/** (record, slot, value) */
export const wideStore = (d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> => ({
  name: "__wide_store",
  typeIdx,
  exported: false,
  locals: [],
  body: [...bySlot(1, (i) => setFixed(d, 0, i, get(2))), ...storeRow(d, 0, rowOf(1), 2)],
});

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
    recordGet(d.shape, SHAPE.slot),
    set(at.slot),
    get(at.cursor),
    recordGet(d.shape, SHAPE.key),
    ...loadWideValue(d, 0, at.slot),
    n(data),
    ...[get(at.cursor), recordGet(d.shape, SHAPE.count), n(1), { op: "i32.sub" } as const],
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
      ...Array.from({ length: FIXED }, (_, i) => setFixed(d, 0, i, objectNull(ANY_OBJECT))).flat(),
      get(0),
      get(at.table),
      recordSet(d.object, O.props),
      get(at.table),
    ],
  };
}

/** The record gets the shape that `next` loads and its number of keys. */
export function publishShape(d: WideLayout, owner: number, next: readonly NeutralInstr[]): NeutralInstr[] {
  const count: NeutralInstr[] = [...next, recordGet(d.shape, SHAPE.count)];
  return [
    ...[get(owner), ...next, recordSet(d.record, d.shapeField)],
    ...[get(owner), ...count, recordSet(d.object, O.count)],
    ...[get(owner), ...count, recordSet(d.object, O.nextSeq)],
  ];
}

/** (record, next shape, value): the record gets the last key of the shape. */
export function wideAppend(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const [owner, next, value] = [0, 1, 2];
  const { at, locals } = localSlotTable(3, {
    values: { name: "values", type: nullableRef(d.values) },
    slot: i32Local("slot"),
    row: i32Local("row"),
    room: i32Local("room"),
    start: { name: "start", type: nullableRef(d.shape) },
  });
  const publishValues: NeutralInstr[] = [get(owner), get(at.values), recordSet(d.record, d.valuesField)];
  // The next object that starts like this one gets the room at once: the array is made at the first key with a row.
  const rememberRoom: NeutralInstr[] = [
    get(next),
    set(at.start),
    ...whileLoopInstrs<NeutralInstr>([
      get(at.start),
      recordGet(d.shape, SHAPE.slot),
      n(FIXED),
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
    get(at.row),
    get(at.row),
    n(1),
    { op: "i32.shr_u" },
    { op: "i32.add" },
    n(2),
    { op: "i32.add" },
    tee(at.room),
    { op: "sequence.new_default", type: d.values },
    tee(at.values),
    n(0),
    ...valuesOf(d, owner),
    n(0),
    get(at.row),
    { op: "sequence.copy", to: d.values, from: d.values },
    ...publishValues,
    ...rememberRoom,
  ];
  return {
    name: "__wide_append",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...[get(next), recordGet(d.shape, SHAPE.slot), set(at.slot), ...hasRow(at.slot)],
      ifEmpty<NeutralInstr>([
        ...[...rowOf(at.slot), set(at.row)],
        ...[...valuesOf(d, owner), tee(at.values), { op: "object.is_null" } as const],
        ifEmpty<NeutralInstr>(
          [
            get(next),
            recordGet(d.shape, SHAPE.room),
            { op: "sequence.new_default", type: d.values },
            set(at.values),
            ...publishValues,
          ],
          [get(at.row), get(at.values), { op: "sequence.length" }, { op: "i32.ge_u" }, ifEmpty<NeutralInstr>(grow)],
        ),
      ]),
      ...storeWideValue(d, owner, at.slot, value),
      ...publishShape(d, owner, [get(next)]),
    ],
  };
}
