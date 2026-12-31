// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9448) The shapes of wide records: how a key is found in one, and how one leads to the next.
import {
  block,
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
import {
  childShape,
  comparable,
  FIXED,
  hashKeys,
  matchesReference,
  rootShape,
  SHAPE,
  type WideLayout,
} from "./wide-record-layout.js";

/** A miss and a hash collision. The latter requires the ordinary string or symbol equality check. */
export const ABSENT = -1;
export const UNCERTAIN = -2;

// An object with more keys, or beyond the shapes, is a dictionary and becomes an ordinary object.
const MAX_KEYS = 64;
const MAX_CHILDREN = 64;
const MAX_SHAPES = 1 << 14;
/** What {@link wideStep} leaves to others: it makes a shape while there are fewer children and more shapes left. */
export interface ShapeLimits {
  readonly children: number;
  readonly left: number;
  /** After so many refusals all shapes are forgotten: keys that never come again must not keep later ones out for good. */
  readonly refusals?: number;
}
export const PROGRAM_SHAPES: ShapeLimits = { children: MAX_CHILDREN, left: 0 };
/** The keys of a text can be any, and must not use up the shapes for the objects that the program writes down. */
export const PARSED_SHAPES: ShapeLimits = { children: MAX_CHILDREN / 2, left: MAX_SHAPES / 2, refusals: 256 };
/** A child found behind so many others goes to the front. */
const NEAR = 4;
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

/** The globals of the shapes: how many may still be made, how many were refused, the roots, the last answers of {@link wideRoot}, the fixed keys. */
export function installShapeGlobals(d: WideLayout, globals: GlobalDef<NeutralInstr>[]) {
  const add = (name: string, type: ValType, init: NeutralInstr): number =>
    globals.push({ name, type, mutable: true, init: [init] }) - 1;
  const shape = nullableRef(d.shape);
  return {
    left: add("wideShapesLeft", { kind: "i32" }, n(MAX_SHAPES)),
    refused: add("wideShapesRefused", { kind: "i32" }, n(0)),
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
        ...matchesReference(key),
        ifEmpty<NeutralInstr>([...shapeField(d, at.found, "slot"), ret]),
        ...shapeField(d, at.found, "hash"),
        get(hash),
        { op: "i32.eq" },
        ifEmpty<NeutralInstr>([n(UNCERTAIN), ret]),
        ...increment(at.probe),
      ]),
      { op: "unreachable" },
    ],
  };
}

/** (shape, key, hash): the shape with one key more, null where there would be too many. */
export function wideStep(
  d: WideLayout,
  typeIdx: number,
  globals: ShapeGlobals,
  limits: ShapeLimits,
): WasmFunction<NeutralInstr> {
  const { at, locals } = localSlotTable(3, {
    child: { name: "child", type: nullableRef(d.shape) },
    before: { name: "before", type: nullableRef(d.shape) },
    keys: { name: "keys", type: nullableRef(d.values) },
    count: i32Local("count"),
    slot: i32Local("slot"),
  });
  /** The slot of a fixed key is its position among them. Any other key gets the next one behind them. */
  const chooseSlot: NeutralInstr[] = whileLoopInstrs<NeutralInstr>([
    ...[get(at.slot), globalGet(globals.fixedKeys), { op: "sequence.length" } as const, { op: "i32.ge_u" } as const],
    ifEmpty<NeutralInstr>([...shapeField(d, 0, "rows"), n(FIXED), { op: "i32.add" }, set(at.slot), brOut(2)]),
    ...[globalGet(globals.fixedKeys), get(at.slot), { op: "sequence.get", type: d.values } as const, comparable],
    ...matchesReference(1),
    brIf(1),
    ...increment(at.slot),
  ]);
  const remember = (field: "last" | "first"): NeutralInstr[] => [
    get(0),
    get(at.child),
    recordSet(d.shape, SHAPE[field]),
  ];
  const moveToFront: NeutralInstr[] = [
    ...[get(at.before), ...shapeField(d, at.child, "sibling"), recordSet(d.shape, SHAPE.sibling)],
    ...[get(at.child), ...shapeField(d, 0, "first"), recordSet(d.shape, SHAPE.sibling)],
    ...remember("first"),
  ];
  // The records keep their shapes, which later objects no longer find.
  const forget: NeutralInstr[] = [
    ...[n(0), globalSet(globals.refused)],
    ...[n(MAX_SHAPES), globalSet(globals.left)],
    ...[objectNull(d.shape), globalSet(globals.roots)],
    ...[objectNull(d.shape), globalSet(globals.lastRoot)],
  ];
  const countRefusal: NeutralInstr[] =
    limits.refusals === undefined
      ? []
      : [
          ...[globalGet(globals.refused), n(1), { op: "i32.add" } as const, globalSet(globals.refused)],
          ...[globalGet(globals.refused), n(limits.refusals), { op: "i32.ge_u" } as const],
          ifEmpty<NeutralInstr>(forget),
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
        ...matchesReference(1),
        ifEmpty<NeutralInstr>([
          ...[get(at.count), n(NEAR), { op: "i32.gt_u" } as const, ifEmpty<NeutralInstr>(moveToFront)],
          ...remember("last"),
          ...[get(at.child), ret],
        ]),
        ...increment(at.count),
        get(at.child),
        set(at.before),
        ...shapeField(d, at.child, "sibling"),
        set(at.child),
      ]),
      get(at.count),
      n(limits.children),
      { op: "i32.ge_u" },
      ...shapeField(d, 0, "count"),
      n(MAX_KEYS),
      { op: "i32.ge_u" },
      { op: "i32.or" },
      globalGet(globals.left),
      n(limits.left),
      { op: "i32.le_u" },
      { op: "i32.or" },
      ifEmpty<NeutralInstr>([...countRefusal, objectNull(d.shape), ret]),
      globalGet(globals.left),
      n(1),
      { op: "i32.sub" },
      globalSet(globals.left),
      ...chooseSlot,
      ...childShape(d, 0, 1, 2, at.slot, at.keys),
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

/** The part of an absence proof shared by arrays, grouped fills and individual shape transitions. */
export type Absence = "proto" | "top" | "protoSeq" | "topSeq";

/** Arrays and fills remember two levels. A shape alone can also witness a third, terminal prototype. */
export function unchangedPrototypes(
  d: WideLayout,
  owner: number,
  seen: (field: Absence) => NeutralInstr[],
  shape?: number,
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
  // A shorter chain is safe. For a live third link, first prove identity, then read the terminal object's fields.
  const terminal = (next: number): NeutralInstr => {
    const tail = shapeField(d, next, "tail");
    return ifEmpty<NeutralInstr>(
      [],
      [
        ...[...top, parent, ...tail, same, eqz, brIf(1)],
        ...[...tail, parent, isNull, eqz, brIf(1)],
        ...[
          ...tail,
          recordGet(d.object, O.nextSeq),
          ...shapeField(d, next, "tailSeq"),
          { op: "i32.ne" } as const,
          brIf(1),
        ],
      ],
    );
  };
  return [
    ...top,
    isNull,
    brIf(0),
    ...[get(owner), parent, ...proto, same, ...unless],
    ...[...proto, parent, ...top, same, ...unless],
    ...[...top, parent, isNull, ...(shape === undefined ? unless : [terminal(shape)])],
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

/** Leaves unless the prototype chain of `owner` still lacks the last key of `next`. */
export const provenAbsent = (d: WideLayout, owner: number, next: number): NeutralInstr[] =>
  unchangedPrototypes(d, owner, (field) => shapeField(d, next, field), next);

/**
 * (record, next shape, key, hash): whether an assignment of a key the record lacks makes an own property (§10.1.9.2).
 * Only a proved absence, never a writable inherited property, is reusable. Every added key advances its owner's counter.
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
    tail: { name: "tail", type: nullableRef(d.object) },
  });
  const ask = (funcIdx: number): NeutralInstr[] => [get(owner), get(key), get(hash), { op: "call", funcIdx }];
  return {
    name: "__wide_appends",
    typeIdx,
    exported: false,
    locals,
    body: [
      block([...provenAbsent(d, owner, next), n(1), ret]),
      get(owner),
      recordGet(d.object, O.proto),
      tee(at.proto),
      isNull,
      ifEmpty<NeutralInstr>([n(0), ret]),
      ...ask(absent),
      eqz,
      ifEmpty<NeutralInstr>([...ask(shadows), ret]),
      block([
        ...[get(at.proto), ...shapeField(d, next, "proto"), same, eqz, brIf(0)],
        ...[get(at.proto), recordGet(d.object, O.proto), tee(at.top), isNull, brIf(0)],
        ...[get(at.top), recordGet(d.object, O.proto), tee(at.tail), isNull],
        ifEmpty<NeutralInstr>(
          [],
          [
            ...[get(at.tail), recordGet(d.object, O.proto), isNull, eqz, brIf(1)],
            ...[get(next), get(at.tail), recordGet(d.object, O.nextSeq), recordSet(d.shape, SHAPE.tailSeq)],
          ],
        ),
        get(next),
        get(at.tail),
        recordSet(d.shape, SHAPE.tail),
        ...rememberPrototypes(d, next, at.proto, at.top),
      ]),
      n(1),
    ],
  };
}
