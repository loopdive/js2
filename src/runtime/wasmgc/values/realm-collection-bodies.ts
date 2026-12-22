// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The storage of a keyed collection (§24.1-24.4), the bodies of `js.object.collection-*`. A collection is an
 * ordinary object with three private slots: its keys and its values, two vectors appended in insertion order, and the
 * count of its live entries. A removed entry stays in place with a tombstone as its key (the keys vector itself, which
 * is no program value), so an entry's index never changes and an iteration in progress passes over it; the vectors
 * only grow. Keys are compared by SameValue: the caller canonicalizes -0.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { testBrand } from "./ordinary-object-descriptor-common.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The private slots in field order, as offsets from the carrier's first. */
export const COLLECTION_SLOT = Object.freeze({ keys: 0, values: 1, size: 2 } as const);
const VECTOR_FIELD = { length: 0, data: 1 } as const;

export interface CollectionOperands {
  readonly collectionTypeIdx: number;
  /** (#8480) The index of the carrier's first private slot. */
  readonly firstSlot: number;
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: number;
  readonly vectorTypeIdx: number;
  readonly vectorArrayTypeIdx: number;
  /** The realm's `() -> vector` and `(vector, value)` append, both over externrefs. */
  readonly newVector: FuncHandle;
  readonly push: FuncHandle;
  readonly sameValue: FuncHandle;
}

const get = (index: number): Instr => ({ op: "local.get", index });
const set = (index: number): Instr => ({ op: "local.set", index });
const i32 = (value: number): Instr => ({ op: "i32.const", value });
const EMPTY = { kind: "empty" } as const;
const COLLECTION = 0;

/** The collection in param 0, cast. */
const collection = (d: CollectionOperands): Instr[] => [
  get(COLLECTION),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.collectionTypeIdx },
];
/** The collection's vector in the slot `slot`. */
const vector = (d: CollectionOperands, slot: number): Instr[] => [
  ...collection(d),
  { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + slot },
];
const vectorData = (d: CollectionOperands, slot: number): Instr[] => [
  ...vector(d, slot),
  { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_FIELD.data },
];
/** The number of entries ever appended, live or removed. */
const used = (d: CollectionOperands): Instr[] => [
  ...vector(d, COLLECTION_SLOT.keys),
  { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_FIELD.length },
];
const keyAt = (d: CollectionOperands, index: number): Instr[] => [
  ...vectorData(d, COLLECTION_SLOT.keys),
  get(index),
  { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
];
/** Whether the key on the stack is a tombstone. */
const isTombstone = (d: CollectionOperands): Instr[] => [
  { op: "any.convert_extern" },
  { op: "ref.test", typeIdx: d.vectorTypeIdx },
];
const tombstone = (d: CollectionOperands): Instr[] => [
  ...vector(d, COLLECTION_SLOT.keys),
  { op: "extern.convert_any" },
];
/** Store `value` at the i32 local `index` of the vector in the slot `slot`. */
const store = (d: CollectionOperands, slot: number, index: number, value: Instr[]): Instr[] => [
  ...vectorData(d, slot),
  get(index),
  ...value,
  { op: "array.set", typeIdx: d.vectorArrayTypeIdx },
];
/** Add `delta` to the count of live entries. */
const resize = (d: CollectionOperands, delta: number): Instr[] => [
  ...collection(d),
  ...collection(d),
  { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + COLLECTION_SLOT.size },
  i32(delta),
  { op: "i32.add" },
  { op: "struct.set", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + COLLECTION_SLOT.size },
];
/** Turn the entry at the i32 local `index` into a tombstone that holds no value. */
const bury = (d: CollectionOperands, index: number): Instr[] => [
  ...store(d, COLLECTION_SLOT.keys, index, tombstone(d)),
  ...store(d, COLLECTION_SLOT.values, index, [{ op: "ref.null.extern" }]),
];
/** `for (; index < used; index++) body`, where `body` may leave the function. */
const scan = (d: CollectionOperands, index: number, body: Instr[]): Instr[] => [
  {
    op: "block",
    blockType: EMPTY,
    body: [
      {
        op: "loop",
        blockType: EMPTY,
        body: [
          get(index),
          ...used(d),
          { op: "i32.ge_u" },
          { op: "br_if", depth: 1 },
          ...body,
          get(index),
          i32(1),
          { op: "i32.add" },
          set(index),
          { op: "br", depth: 0 },
        ],
      },
    ],
  },
];
const I32_LOCAL = (name: string): LocalDef => ({ name, type: { kind: "i32" } });
const toIndex = (param: number, local: number): Instr[] => [get(param), { op: "i32.trunc_sat_f64_s" }, set(local)];
const answerIndex = (local: number): Instr[] => [get(local), { op: "f64.convert_i32_s" }, { op: "return" }];
const NONE: Instr = { op: "f64.const", value: -1 };

/** A new, empty vector as its typed reference. */
const newVector = (d: CollectionOperands): Instr[] => [
  { op: "call", funcIdx: d.newVector },
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.vectorTypeIdx },
];

/**
 * A new, empty collection whose [[Prototype]] `prototype` pushes (an ordinary object's externref) and whose brand is
 * `brand`, as an externref.
 */
export function createRealmCollection(d: CollectionOperands, prototype: readonly Instr[], brand: RealmBrand): Instr[] {
  return [
    ...nativeObjectHeader(d.objectTypeIdx, d.mapTypeIdx, prototype, brand),
    ...newVector(d),
    ...newVector(d),
    i32(0),
    { op: "struct.new", typeIdx: d.collectionTypeIdx },
    { op: "extern.convert_any" },
  ];
}

/** `(kind) -> collection`: {@link createRealmCollection} of the one of `kinds` whose selector `kind` is, else the last. */
export function buildCollectionCreate(
  kinds: readonly { readonly selector: number; readonly create: Instr[] }[],
): SourceObjectDefinition {
  const [last, ...earlier] = [...kinds].reverse();
  const externref: ValType = { kind: "externref" };
  return {
    locals: [],
    body: earlier.reduce(
      (otherwise, { selector, create }): Instr[] => [
        get(0),
        i32(selector),
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "val", type: externref }, then: create, else: otherwise },
      ],
      last!.create,
    ),
  };
}

/** `(collection, key) -> index`: the live entry whose key is SameValue to `key`, or -1. */
export function buildCollectionFind(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  return {
    locals: [I32_LOCAL("index")],
    body: [
      ...scan(d, INDEX, [
        ...keyAt(d, INDEX),
        ...isTombstone(d),
        { op: "i32.eqz" },
        {
          op: "if",
          blockType: EMPTY,
          then: [
            ...keyAt(d, INDEX),
            get(1),
            { op: "call", funcIdx: d.sameValue },
            { op: "if", blockType: EMPTY, then: answerIndex(INDEX) },
          ],
        },
      ]),
      NONE,
    ],
  };
}

/** `(collection, from) -> index`: the first live entry at or after `from`, or -1. */
export function buildCollectionNext(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  return {
    locals: [I32_LOCAL("index")],
    body: [
      ...toIndex(1, INDEX),
      ...scan(d, INDEX, [
        ...keyAt(d, INDEX),
        ...isTombstone(d),
        { op: "i32.eqz" },
        { op: "if", blockType: EMPTY, then: answerIndex(INDEX) },
      ]),
      NONE,
    ],
  };
}

/** `(collection, index, part) -> value`: the key (part 0) or the value of the entry `index`. */
export function buildCollectionEntry(d: CollectionOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      get(2),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "ref", typeIdx: d.vectorArrayTypeIdx } },
        then: vectorData(d, COLLECTION_SLOT.values),
        else: vectorData(d, COLLECTION_SLOT.keys),
      },
      get(1),
      { op: "i32.trunc_sat_f64_s" },
      { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
    ],
  };
}

/** `(collection, index, key, value)`: `value` into the entry `index`, or a new entry of `key` for a negative one. */
export function buildCollectionPut(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 4;
  const append = (slot: number, value: number): Instr[] => [
    ...vector(d, slot),
    { op: "extern.convert_any" },
    get(value),
    { op: "call", funcIdx: d.push },
  ];
  return {
    locals: [I32_LOCAL("index")],
    body: [
      ...toIndex(1, INDEX),
      get(INDEX),
      i32(0),
      { op: "i32.lt_s" },
      {
        op: "if",
        blockType: EMPTY,
        then: [...append(COLLECTION_SLOT.keys, 2), ...append(COLLECTION_SLOT.values, 3), ...resize(d, 1)],
        else: store(d, COLLECTION_SLOT.values, INDEX, [get(3)]),
      },
    ],
  };
}

/** `(collection, index)`: remove the live entry `index`. */
export function buildCollectionRemove(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  return { locals: [I32_LOCAL("index")], body: [...toIndex(1, INDEX), ...bury(d, INDEX), ...resize(d, -1)] };
}

/** `(collection)`: remove every entry. */
export function buildCollectionClear(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 1;
  return {
    locals: [I32_LOCAL("index")],
    body: [
      ...scan(d, INDEX, bury(d, INDEX)),
      ...collection(d),
      i32(0),
      { op: "struct.set", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + COLLECTION_SLOT.size },
    ],
  };
}

/**
 * The `size` getter `(this) -> number` of the collection whose brand is `brand` (§24.1.3.10, §24.2.3.9): the count of
 * live entries; `incompatible` for any other receiver.
 */
export function buildCollectionSize(
  d: Pick<CollectionOperands, "collectionTypeIdx" | "firstSlot">,
  brand: RealmBrand,
  boxNumber: FuncHandle,
  incompatible: readonly Instr[],
): SourceObjectDefinition {
  const typed: Instr[] = [get(0), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: d.collectionTypeIdx }];
  const flags: Instr[] = [...typed, { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: OBJECT_FIELD.flags }];
  return {
    locals: [],
    body: [
      get(0),
      { op: "any.convert_extern" },
      { op: "ref.test", typeIdx: d.collectionTypeIdx },
      { op: "if", blockType: { kind: "val", type: { kind: "i32" } }, then: testBrand(flags, brand), else: [i32(0)] },
      { op: "i32.eqz" },
      { op: "if", blockType: EMPTY, then: [...incompatible] },
      ...typed,
      { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + COLLECTION_SLOT.size },
      { op: "f64.convert_i32_s" },
      { op: "call", funcIdx: boxNumber },
    ],
  };
}
