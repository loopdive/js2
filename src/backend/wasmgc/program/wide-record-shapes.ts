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
import { OBJECT_FIELD as O } from "../../../runtime/wasmgc/values/object-layouts.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { GlobalDef, WasmFunction } from "../../../wasm/model/module-records.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { LEVELS } from "./record-shadowing.js";
import { childShape, FIXED, hashKeys, hashOf, rootShape, SHAPE, type WideLayout } from "./wide-record-layout.js";

/** What {@link wideSlot} answers for a key the shape does not have, and where only a comparison of texts can tell. */
export const ABSENT = -1;
export const UNCERTAIN = -2;

// An object with more keys, or beyond the shapes, is a dictionary and becomes an ordinary object.
const MAX_KEYS = 64;
const MAX_CHILDREN = 64;
const MAX_SHAPES = 1 << 14;
/** Prototypes with a root. The objects of any further one, and those with a long chain, start as ordinary objects. */
const MAX_ROOTS = 32;

const ret = { op: "return" } as const;
const isNull = { op: "object.is_null" } as const;
const same = { op: "object.same" } as const;
const and = { op: "i32.and" } as const;
const brIf = (depth: number) => ({ op: "br_if", depth }) as const;
const brOut = (depth: number) => ({ op: "br", depth }) as const;
const shapeField = (d: WideLayout, shape: number, field: keyof typeof SHAPE): NeutralInstr[] => [
  get(shape),
  recordGet(d.shape, SHAPE[field]),
];

/** The fixed keys, whose literals are in these globals, by their slots. */
export const fixedKeysGlobal = (d: WideLayout, keys: readonly number[]): GlobalDef<NeutralInstr> => ({
  name: "wideFixedKeys",
  type: nullableRef(d.values),
  mutable: false,
  init: [...keys.map((key) => globalGet(key)), { op: "sequence.new_fixed", type: d.values, length: keys.length }],
});

/** The globals of the shapes: how many may still be made, the roots, the last answers of {@link wideRoot}, the fixed keys. */
export function installShapeGlobals(d: WideLayout, globals: GlobalDef<NeutralInstr>[]) {
  const add = (name: string, type: ValType, init: NeutralInstr): number =>
    globals.push({ name, type, mutable: true, init: [init] }) - 1;
  const shape = nullableRef(d.shape);
  return {
    left: add("wideShapesLeft", { kind: "i32" }, n(MAX_SHAPES)),
    roots: add("wideRoots", shape, objectNull(d.shape)),
    lastRoot: add("lastWideRoot", shape, objectNull(d.shape)),
    lastRootless: add("lastRootlessPrototype", nullableRef(d.object), objectNull(d.object)),
    fixedKeys: globals.push(fixedKeysGlobal(d, [])) - 1,
  };
}
type ShapeGlobals = ReturnType<typeof installShapeGlobals>;

/** (shape): the keys of the shape by their hashes. */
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
      ...hashKeys(d, [get(0)], d.shapes, at, [get(at.cursor)]),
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
        ifEmpty<NeutralInstr>([...shapeField(d, at.found, "slot"), ret]),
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
    keys: { name: "keys", type: nullableRef(d.keys) },
    count: i32Local("count"),
    slot: i32Local("slot"),
  });
  /** The slot of a fixed key is its position among them. Any other key gets the next one behind them. */
  const chooseSlot: NeutralInstr[] = whileLoopInstrs<NeutralInstr>([
    ...[get(at.slot), globalGet(globals.fixedKeys), { op: "sequence.length" } as const, { op: "i32.ge_u" } as const],
    ifEmpty<NeutralInstr>([...shapeField(d, 0, "rows"), n(FIXED), { op: "i32.add" }, set(at.slot), brOut(2)]),
    ...[globalGet(globals.fixedKeys), get(at.slot), { op: "sequence.get", type: d.values } as const, get(1), same],
    brIf(1),
    ...increment(at.slot),
  ]);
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
      ...chooseSlot,
      ...childShape(d, 0, 1, at.slot, at.keys),
      set(at.child),
      ...remember("first"),
      ...remember("last"),
      get(at.child),
    ],
  };
}

/** (prototype): the shape without keys that its objects start with, null for a prototype without a root. */
export function wideRoot(d: WideLayout, typeIdx: number, globals: ShapeGlobals): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(1, {
    root: { name: "root", type: nullableRef(d.shape) },
    roots: i32Local("roots"),
    parent: { name: "parent", type: nullableRef(d.object) },
    parents: i32Local("parents"),
  });
  const found = (then: NeutralInstr[]): NeutralInstr[] => [
    ...shapeField(d, at.root, "proto"),
    get(0),
    same,
    ifEmpty<NeutralInstr>([...then, get(at.root), ret]),
  ];
  const remember: NeutralInstr[] = [get(at.root), globalSet(globals.lastRoot)];
  const rootless: NeutralInstr[] = [objectNull(d.shape), ret];
  return {
    name: "__wide_root",
    typeIdx,
    exported: false,
    locals,
    body: [
      // Without shapes left, a record would become an ordinary object at its next key.
      globalGet(globals.left),
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>(rootless),
      globalGet(globals.lastRoot),
      tee(at.root),
      isNull,
      ifEmpty<NeutralInstr>([], found([])),
      get(0),
      globalGet(globals.lastRootless),
      same,
      ifEmpty<NeutralInstr>(rootless),
      globalGet(globals.roots),
      set(at.root),
      ...whileLoopInstrs<NeutralInstr>([
        get(at.root),
        isNull,
        brIf(1),
        ...found(remember),
        ...increment(at.roots),
        ...shapeField(d, at.root, "sibling"),
        set(at.root),
      ]),
      get(0),
      set(at.parent),
      ...whileLoopInstrs<NeutralInstr>([
        get(at.parent),
        isNull,
        brIf(1),
        ...increment(at.parents),
        get(at.parent),
        recordGet(d.object, O.proto),
        set(at.parent),
      ]),
      get(at.roots),
      n(MAX_ROOTS),
      { op: "i32.ge_u" },
      get(at.parents),
      n(LEVELS),
      { op: "i32.gt_u" },
      { op: "i32.or" },
      ifEmpty<NeutralInstr>([get(0), globalSet(globals.lastRootless), ...rootless]),
      ...rootShape(d, globalGet(globals.roots), get(0)),
      tee(at.root),
      globalSet(globals.roots),
      ...remember,
      get(at.root),
    ],
  };
}

/** What {@link wideAppends} saw: a prototype and the one above it without a key, and how many keys each had got. */
export type Absence = "proto" | "top" | "protoSeq" | "topSeq";

/** Leaves unless the record in `owner` has the two prototypes that `seen` loads, and neither has got a key since. */
export function unchangedPrototypes(
  d: WideLayout,
  owner: number,
  seen: (field: Absence) => NeutralInstr[],
): NeutralInstr[] {
  const [proto, top] = [seen("proto"), seen("top")];
  const parent = recordGet(d.object, O.proto);
  const unless: NeutralInstr[] = [{ op: "i32.eqz" }, brIf(0)];
  const unchanged = (object: NeutralInstr[], since: "protoSeq" | "topSeq"): NeutralInstr[] => [
    ...object,
    recordGet(d.object, O.nextSeq),
    ...seen(since),
    { op: "i32.eq" },
    ...unless,
  ];
  return [
    ...top,
    isNull,
    brIf(0),
    ...[get(owner), parent, ...proto, same, ...unless],
    ...[...proto, parent, ...top, same, ...unless],
    ...[...top, parent, isNull, ...unless],
    ...unchanged(proto, "protoSeq"),
    ...unchanged(top, "topSeq"),
  ];
}

/** Lets the shape remember the object above its prototype, and how many keys each of the two has got. */
export function rememberPrototypes(d: WideLayout, shape: number, proto: number, top: number): NeutralInstr[] {
  const put = (field: keyof typeof SHAPE, value: NeutralInstr[]): NeutralInstr[] => [
    get(shape),
    ...value,
    recordSet(d.shape, SHAPE[field]),
  ];
  const seq = (object: number): NeutralInstr[] => [get(object), recordGet(d.object, O.nextSeq)];
  return [...put("top", [get(top)]), ...put("protoSeq", seq(proto)), ...put("topSeq", seq(top))];
}

/** Leaves unless both prototypes of the record in `owner` lack the last key of the shape in `next`. */
export const provenAbsent = (d: WideLayout, owner: number, next: number): NeutralInstr[] =>
  unchangedPrototypes(d, owner, (field) => shapeField(d, next, field));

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
  const ask = (funcIdx: number): NeutralInstr[] => [get(owner), get(key), get(hash), { op: "call", funcIdx }];
  return {
    name: "__wide_appends",
    typeIdx,
    exported: false,
    locals,
    body: [
      { op: "block", blockType: { kind: "empty" }, body: [...provenAbsent(d, owner, next), n(1), ret] },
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
      ...ask(absent),
      { op: "i32.eqz" },
      ifEmpty<NeutralInstr>([...ask(shadows), ret]),
      get(at.short),
      ifEmpty<NeutralInstr>([...rememberPrototypes(d, next, at.proto, at.top)]),
      n(1),
    ],
  };
}
