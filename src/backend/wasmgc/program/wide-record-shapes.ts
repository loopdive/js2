// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) The shapes of wide records: how a key is found in one, and how one leads to the next.
import {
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
  nullableRef,
  objectNull,
  recordGet,
  recordSet,
  whileLoopInstrs,
} from "../../../runtime/wasmgc/values/emit-idioms.js";
import { findVacantPropertySlot } from "../../../runtime/wasmgc/values/object-key-bodies.js";
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { childShape, hashOf, rootShape, SHAPE, tableSize, type WideLayout } from "./wide-record-layout.js";

/** What {@link wideSlot} answers for a key the shape does not have, and where only a comparison of texts can tell. */
export const ABSENT = -1;
export const UNCERTAIN = -2;

// An object with more keys, or beyond the shapes, is a dictionary and becomes an ordinary object.
const MAX_KEYS = 64;
const MAX_CHILDREN = 64;
const MAX_SHAPES = 1 << 14;
/** Prototypes with a root of their own. The objects of any further one share a root that knows no prototype. */
const MAX_ROOTS = 64;

const ret = { op: "return" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;
const and = { op: "i32.and" } as const;
const brIf = (depth: number) => ({ op: "br_if", depth }) as const;
const shapeField = (d: WideLayout, shape: number, field: keyof typeof SHAPE): NeutralInstr[] => [
  get(shape),
  recordGet(d.shape, SHAPE[field]),
];

/** The globals of the shapes, by their places after `first`. */
export const shapeGlobals = (first: number) => ({
  shared: first,
  left: first + 1,
  roots: first + 2,
  lastRoot: first + 3,
});
type ShapeGlobals = ReturnType<typeof shapeGlobals>;

export function shapeGlobalDefs(d: WideLayout): GlobalDef<NeutralInstr>[] {
  const none = objectNull(d.shape);
  const shape = nullableRef(d.shape);
  return [
    { name: "sharedWideRoot", type: shape, mutable: false, init: rootShape(d, none, objectNull(d.object)) },
    { name: "wideShapesLeft", type: { kind: "i32" }, mutable: true, init: [n(MAX_SHAPES)] },
    { name: "wideRoots", type: shape, mutable: true, init: [none] },
    { name: "lastWideRoot", type: shape, mutable: true, init: [none] },
  ];
}

/** (shape): the keys of the shape by their hashes, with open addressing. */
export function wideTable(d: WideLayout, typeIdx: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(1, {
    table: { name: "table", type: nullableRef(d.shapes) },
    cursor: { name: "cursor", type: nullableRef(d.shape) },
    mask: i32Local("mask"),
    probe: i32Local("probe"),
  });
  return {
    name: "__wide_table",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...tableSize(at.mask, shapeField(d, 0, "count")),
      get(at.mask),
      { op: "sequence.new_default", type: d.shapes },
      set(at.table),
      get(at.mask),
      n(1),
      { op: "i32.sub" },
      set(at.mask),
      get(0),
      set(at.cursor),
      ...whileLoopInstrs<NeutralInstr>([
        ...shapeField(d, at.cursor, "count"),
        { op: "i32.eqz" },
        brIf(1),
        ...shapeField(d, at.cursor, "key"),
        hashOf(d),
        get(at.mask),
        and,
        set(at.probe),
        ...findVacantPropertySlot(d.shapes, at.table, at.probe, get(at.mask)),
        get(at.table),
        get(at.probe),
        get(at.cursor),
        { op: "sequence.set", type: d.shapes },
        ...shapeField(d, at.cursor, "parent"),
        set(at.cursor),
      ]),
      get(0),
      get(at.table),
      recordSet(d.shape, SHAPE.table),
      get(at.table),
    ],
  };
}

/** (shape, key, hash): the place of the key's value, {@link ABSENT} or {@link UNCERTAIN}. */
export function wideSlot(d: WideLayout, typeIdx: number, table: number): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(3, {
    table: { name: "table", type: nullableRef(d.shapes) },
    found: { name: "found", type: nullableRef(d.shape) },
    probe: i32Local("probe"),
  });
  const [shape, key, hash] = [0, 1, 2];
  return {
    name: "__wide_slot",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...shapeField(d, shape, "table"),
      tee(at.table),
      isNull,
      ifEmpty<NeutralInstr>([get(shape), { op: "call", funcIdx: table }, set(at.table)]),
      get(hash),
      set(at.probe),
      ...whileLoopInstrs<NeutralInstr>([
        get(at.table),
        get(at.probe),
        get(at.table),
        { op: "sequence.length" },
        n(1),
        { op: "i32.sub" },
        and,
        { op: "sequence.get", type: d.shapes },
        tee(at.found),
        isNull,
        ifEmpty<NeutralInstr>([n(ABSENT), ret]),
        ...shapeField(d, at.found, "key"),
        get(key),
        same,
        ifEmpty<NeutralInstr>([...shapeField(d, at.found, "count"), n(1), { op: "i32.sub" }, ret]),
        ...shapeField(d, at.found, "key"),
        hashOf(d),
        get(hash),
        { op: "i32.eq" },
        ifEmpty<NeutralInstr>([n(UNCERTAIN), ret]),
        ...increment(at.probe),
      ]),
      { op: "unreachable" },
    ],
  };
}

/** (shape, key): the shape with one key more, null where there would be too many. */
export function wideStep(d: WideLayout, typeIdx: number, globals: ShapeGlobals): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(2, {
    child: { name: "child", type: nullableRef(d.shape) },
    count: i32Local("count"),
  });
  const remember = (field: "last" | "first"): NeutralInstr[] => [
    get(0),
    get(at.child),
    recordSet(d.shape, SHAPE[field]),
  ];
  return {
    name: "__wide_step",
    typeIdx,
    exported: false,
    locals,
    body: [
      ...shapeField(d, 0, "first"),
      set(at.child),
      ...whileLoopInstrs<NeutralInstr>([
        get(at.child),
        isNull,
        brIf(1),
        ...shapeField(d, at.child, "key"),
        get(1),
        same,
        ifEmpty<NeutralInstr>([...remember("last"), get(at.child), ret]),
        ...increment(at.count),
        ...shapeField(d, at.child, "sibling"),
        set(at.child),
      ]),
      get(at.count),
      n(MAX_CHILDREN),
      { op: "i32.ge_u" },
      ...shapeField(d, 0, "count"),
      n(MAX_KEYS),
      { op: "i32.ge_u" },
      { op: "i32.or" },
      globalGet(globals.left),
      { op: "i32.eqz" },
      { op: "i32.or" },
      ifEmpty<NeutralInstr>([objectNull(d.shape), ret]),
      globalGet(globals.left),
      n(1),
      { op: "i32.sub" },
      globalSet(globals.left),
      ...childShape(d, 0, 1),
      set(at.child),
      ...remember("first"),
      ...remember("last"),
      get(at.child),
    ],
  };
}

/** (prototype): the shape without keys that its objects start with. */
export function wideRoot(d: WideLayout, typeIdx: number, globals: ShapeGlobals): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(1, {
    root: { name: "root", type: nullableRef(d.shape) },
    count: i32Local("count"),
  });
  const found = (then: NeutralInstr[]): NeutralInstr[] => [
    ...shapeField(d, at.root, "proto"),
    get(0),
    same,
    ifEmpty<NeutralInstr>([...then, get(at.root), ret]),
  ];
  const remember: NeutralInstr[] = [get(at.root), globalSet(globals.lastRoot)];
  return {
    name: "__wide_root",
    typeIdx,
    exported: false,
    locals,
    body: [
      globalGet(globals.lastRoot),
      tee(at.root),
      isNull,
      ifEmpty<NeutralInstr>([], found([])),
      globalGet(globals.roots),
      set(at.root),
      ...whileLoopInstrs<NeutralInstr>([
        get(at.root),
        isNull,
        brIf(1),
        ...found(remember),
        ...increment(at.count),
        ...shapeField(d, at.root, "sibling"),
        set(at.root),
      ]),
      get(at.count),
      n(MAX_ROOTS),
      { op: "i32.ge_u" },
      ifEmpty<NeutralInstr>([globalGet(globals.shared), ret]),
      ...rootShape(d, globalGet(globals.roots), get(0)),
      tee(at.root),
      globalSet(globals.roots),
      ...remember,
      get(at.root),
    ],
  };
}

/**
 * (record, next shape, key, hash): whether an assignment of a key the record lacks makes an own property (§10.1.9.2).
 * The shape remembers a prototype and the one above it, both without the key: a prototype that gets a key counts on.
 */
export function wideAppends(
  d: WideLayout,
  typeIdx: number,
  absent: number,
  shadows: number,
): WasmFunction<NeutralInstr> {
  const [owner, next, key, hash] = [0, 1, 2, 3];
  const { at, locals } = localSlotTable(4, {
    proto: { name: "proto", type: nullableRef(d.object) },
    top: { name: "top", type: nullableRef(d.object) },
    short: i32Local("short"),
  });
  const seq = (object: number): NeutralInstr[] => [get(object), recordGet(d.object, O.nextSeq)];
  const ask = (funcIdx: number): NeutralInstr[] => [get(owner), get(key), get(hash), { op: "call", funcIdx }];
  return {
    name: "__wide_appends",
    typeIdx,
    exported: false,
    locals,
    body: [
      get(owner),
      recordGet(d.object, O.proto),
      tee(at.proto),
      isNull,
      ifEmpty<NeutralInstr>([n(0), ret]),
      get(at.proto),
      recordGet(d.object, O.proto),
      tee(at.top),
      isNull,
      ifEmpty<NeutralInstr>(
        [],
        [
          get(at.top),
          recordGet(d.object, O.proto),
          isNull,
          get(at.proto),
          ...shapeField(d, next, "proto"),
          same,
          and,
          set(at.short),
        ],
      ),
      get(at.short),
      ifEmpty<NeutralInstr>([
        get(at.top),
        ...shapeField(d, next, "top"),
        same,
        ...seq(at.proto),
        ...shapeField(d, next, "protoSeq"),
        { op: "i32.eq" },
        and,
        ...seq(at.top),
        ...shapeField(d, next, "topSeq"),
        { op: "i32.eq" },
        and,
        ifEmpty<NeutralInstr>([n(1), ret]),
      ]),
      ...ask(absent),
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([...ask(shadows), ret]),
      get(at.short),
      ifEmpty<NeutralInstr>([
        get(next),
        get(at.top),
        recordSet(d.shape, SHAPE.top),
        get(next),
        ...seq(at.proto),
        recordSet(d.shape, SHAPE.protoSeq),
        get(next),
        ...seq(at.top),
        recordSet(d.shape, SHAPE.topSeq),
      ]),
      n(1),
    ],
  };
}
