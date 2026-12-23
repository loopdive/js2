// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The storage of a keyed collection (§24.1-24.4), the bodies of `js.object.collection-*`. A collection is an
 * ordinary object with private slots: its keys and its values, two vectors appended in insertion order, the count of its
 * live entries and (#8482) of the removed ones before the first live, and the hash index of its entries
 * (`collection-index-bodies.ts`). A removed entry stays in place with a tombstone as its key (the keys vector itself,
 * which is no program value), so an entry's index never changes and an iteration in progress passes over it; the
 * vectors only grow. Keys are compared by SameValue: the caller canonicalizes -0.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle, Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import {
  buildIndexAddDefinition,
  findIndexed,
  indexLastEntry,
  indexLastEntryLocals,
  type CollectionIndexOperands,
  type IndexedCollection,
} from "./collection-index-bodies.js";
import { counterLoopInstrs, i32Const, i32If, i32Local, ifEmpty, localGet, localSet, localTee } from "./emit-idioms.js";
import { OBJECT_FIELD } from "./object-layouts.js";
import { testBrand } from "./ordinary-object-descriptor-common.js";
import { nativeObjectHeader } from "./ordinary-object-storage-bodies.js";
import type { SourceObjectDefinition } from "./source-object-bodies.js";

/** The private slots in field order, as offsets from the carrier's first. */
export const COLLECTION_SLOT = Object.freeze({
  keys: 0,
  values: 1,
  size: 2,
  first: 3,
  index: 4,
  filled: 5,
  whole: 6,
} as const);
const VECTOR_FIELD = { length: 0, data: 1 } as const;

export interface CollectionOperands extends CollectionIndexOperands {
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

/** What a body needs to read and write the slots and the entries. */
type CollectionLayout = Pick<
  CollectionOperands,
  "collectionTypeIdx" | "firstSlot" | "vectorTypeIdx" | "vectorArrayTypeIdx" | "indexTypeIdx"
>;

const COLLECTION = 0;

/** The collection in param 0, cast. */
const collection = (d: CollectionLayout): Instr[] => [
  localGet(COLLECTION),
  { op: "any.convert_extern" },
  { op: "ref.cast", typeIdx: d.collectionTypeIdx },
];
const vectorData = (d: CollectionLayout, slot: number): Instr[] => [
  ...readSlot(d, slot),
  { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_FIELD.data },
];
const readSlot = (d: CollectionLayout, slot: number): Instr[] => [
  ...collection(d),
  { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + slot },
];
const writeSlot = (d: CollectionLayout, slot: number, value: Instr[]): Instr[] => [
  ...collection(d),
  ...value,
  { op: "struct.set", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + slot },
];
/** The number of entries ever appended, live or removed. */
const used = (d: CollectionLayout): Instr[] => [
  ...readSlot(d, COLLECTION_SLOT.keys),
  { op: "struct.get", typeIdx: d.vectorTypeIdx, fieldIdx: VECTOR_FIELD.length },
];
const keyAt = (d: CollectionLayout, index: Instr[]): Instr[] => [
  ...vectorData(d, COLLECTION_SLOT.keys),
  ...index,
  { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
];
/** Whether the entry at the index `index` pushes is live: its key is no tombstone. */
const isLive = (d: CollectionLayout, index: Instr[]): Instr[] => [
  ...keyAt(d, index),
  { op: "any.convert_extern" },
  { op: "ref.test", typeIdx: d.vectorTypeIdx },
  { op: "i32.eqz" },
];
const tombstone = (d: CollectionOperands): Instr[] => [
  ...readSlot(d, COLLECTION_SLOT.keys),
  { op: "extern.convert_any" },
];
/** Store `value` at the i32 local `index` of the vector in the slot `slot`. */
const store = (d: CollectionOperands, slot: number, index: number, value: Instr[]): Instr[] => [
  ...vectorData(d, slot),
  localGet(index),
  ...value,
  { op: "array.set", typeIdx: d.vectorArrayTypeIdx },
];
/** Add `delta` to the count of live entries. */
const resize = (d: CollectionOperands, delta: number): Instr[] =>
  writeSlot(d, COLLECTION_SLOT.size, [...readSlot(d, COLLECTION_SLOT.size), i32Const(delta), { op: "i32.add" }]);
/** The collection as its index's bodies see it. */
const indexed = (d: CollectionLayout): IndexedCollection => ({
  self: [localGet(COLLECTION)],
  table: readSlot(d, COLLECTION_SLOT.index),
  filled: readSlot(d, COLLECTION_SLOT.filled),
  first: readSlot(d, COLLECTION_SLOT.first),
  size: readSlot(d, COLLECTION_SLOT.size),
  used: used(d),
  whole: readSlot(d, COLLECTION_SLOT.whole),
  setTable: (value) => writeSlot(d, COLLECTION_SLOT.index, value),
  setFilled: (value) => writeSlot(d, COLLECTION_SLOT.filled, value),
  setWhole: (value) => writeSlot(d, COLLECTION_SLOT.whole, value),
  keyAt: (index) => keyAt(d, index),
  isLive: (index) => isLive(d, index),
});
/** Turn the entry at the i32 local `index` into a tombstone that holds no value. */
const bury = (d: CollectionOperands, index: number): Instr[] => [
  ...store(d, COLLECTION_SLOT.keys, index, tombstone(d)),
  ...store(d, COLLECTION_SLOT.values, index, [{ op: "ref.null.extern" }]),
];
/** `for (; index < used; index++) body`, where `body` may leave the function. */
const scan = (d: CollectionOperands, index: number, body: Instr[]): Instr[] =>
  counterLoopInstrs<Instr>({ i: index, bound: used(d), body });
const toIndex = (param: number, local: number): Instr[] => [
  localGet(param),
  { op: "i32.trunc_sat_f64_s" },
  localSet(local),
];
const answerIndex = (local: number): Instr[] => [localGet(local), { op: "f64.convert_i32_s" }, { op: "return" }];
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
    ...nativeObjectHeader(d, prototype, brand),
    ...newVector(d),
    ...newVector(d),
    i32Const(0),
    i32Const(0),
    { op: "ref.null", typeIdx: d.indexTypeIdx },
    i32Const(0),
    i32Const(0),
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
        localGet(0),
        i32Const(selector),
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "val", type: externref }, then: create, else: otherwise },
      ],
      last!.create,
    ),
  };
}

/**
 * `(collection, key) -> index`: the live entry whose key is SameValue to `key`. Where there is none, a negative number,
 * {@link buildCollectionPut}'s operand for a new entry: -1 less the key's unsigned hash, which is 0 without an index.
 */
export function buildCollectionFind(d: CollectionOperands): SourceObjectDefinition {
  const [KEY, INDEX, TABLE, HASH, AT] = [1, 2, 3, 4, 5] as const;
  // A tombstone equals no key.
  const equals: Instr[] = [...keyAt(d, [localGet(INDEX)]), localGet(KEY), { op: "call", funcIdx: d.sameValue }];
  const found = answerIndex(INDEX);
  return {
    locals: [
      i32Local("index"),
      { name: "table", type: { kind: "ref_null", typeIdx: d.indexTypeIdx } },
      i32Local("hash"),
      i32Local("at"),
    ],
    body: [
      ...readSlot(d, COLLECTION_SLOT.index),
      localTee(TABLE),
      { op: "ref.is_null" },
      ifEmpty(
        [...readSlot(d, COLLECTION_SLOT.first), localSet(INDEX), ...scan(d, INDEX, [...equals, ifEmpty(found)])],
        findIndexed(
          d,
          { table: TABLE, hash: HASH, at: AT, entry: INDEX },
          [localGet(KEY), ...readSlot(d, COLLECTION_SLOT.whole)],
          equals,
          found,
        ),
      ),
      NONE,
      localGet(HASH),
      { op: "f64.convert_i32_u" },
      { op: "f64.sub" },
    ],
  };
}

/** {@link buildIndexAddDefinition} for a collection. */
export const buildCollectionIndexAdd = (d: CollectionLayout): SourceObjectDefinition =>
  buildIndexAddDefinition(d, indexed(d));

/** `(collection, from) -> index`: the first live entry at or after `from`, or -1. */
export function buildCollectionNext(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  const first = readSlot(d, COLLECTION_SLOT.first);
  return {
    locals: [i32Local("index")],
    body: [
      ...toIndex(1, INDEX),
      localGet(INDEX),
      ...first,
      { op: "i32.lt_s" },
      ifEmpty([...first, localSet(INDEX)]),
      ...scan(d, INDEX, [...isLive(d, [localGet(INDEX)]), ifEmpty(answerIndex(INDEX))]),
      NONE,
    ],
  };
}

/** `(collection, index, part) -> value`: the key (part 0) or the value of the entry `index`. */
export function buildCollectionEntry(d: CollectionOperands): SourceObjectDefinition {
  return {
    locals: [],
    body: [
      localGet(2),
      {
        op: "if",
        blockType: { kind: "val", type: { kind: "ref", typeIdx: d.vectorArrayTypeIdx } },
        then: vectorData(d, COLLECTION_SLOT.values),
        else: vectorData(d, COLLECTION_SLOT.keys),
      },
      localGet(1),
      { op: "i32.trunc_sat_f64_s" },
      { op: "array.get", typeIdx: d.vectorArrayTypeIdx },
    ],
  };
}

/**
 * `(collection, index, key, value)`: `value` into the entry `index`, or a new entry of `key` for a negative one, which
 * is what {@link buildCollectionFind} answered for `key` with the collection unchanged since.
 */
export function buildCollectionPut(d: CollectionOperands): SourceObjectDefinition {
  const [INDEX, HASH] = [4, 5] as const;
  const append = (slot: number, value: number): Instr[] => [
    ...readSlot(d, slot),
    { op: "extern.convert_any" },
    localGet(value),
    { op: "call", funcIdx: d.push },
  ];
  return {
    locals: [i32Local("index"), i32Local("hash"), ...indexLastEntryLocals(d)],
    body: [
      ...toIndex(1, INDEX),
      localGet(INDEX),
      i32Const(0),
      { op: "i32.ge_s" },
      ifEmpty([...store(d, COLLECTION_SLOT.values, INDEX, [localGet(3)]), { op: "return" }]),
      NONE,
      localGet(1),
      { op: "f64.sub" },
      { op: "i32.trunc_sat_f64_u" },
      localSet(HASH),
      ...append(COLLECTION_SLOT.keys, 2),
      ...append(COLLECTION_SLOT.values, 3),
      ...resize(d, 1),
      ...indexLastEntry(d, indexed(d), HASH, HASH + 1),
    ],
  };
}

/** `(collection, index)`: remove the live entry `index`; where it was the first, the next live one is. */
export function buildCollectionRemove(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  return {
    locals: [i32Local("index")],
    body: [
      ...toIndex(1, INDEX),
      ...bury(d, INDEX),
      ...resize(d, -1),
      localGet(INDEX),
      ...readSlot(d, COLLECTION_SLOT.first),
      { op: "i32.ne" },
      ifEmpty([{ op: "return" }]),
      ...scan(d, INDEX, [...isLive(d, [localGet(INDEX)]), { op: "br_if", depth: 1 }]),
      ...writeSlot(d, COLLECTION_SLOT.first, [localGet(INDEX)]),
    ],
  };
}

/** `(collection)`: remove every entry. */
export function buildCollectionClear(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 1;
  return {
    locals: [i32Local("index")],
    body: [
      ...readSlot(d, COLLECTION_SLOT.first),
      localSet(INDEX),
      ...scan(d, INDEX, bury(d, INDEX)),
      ...writeSlot(d, COLLECTION_SLOT.first, [localGet(INDEX)]),
      ...writeSlot(d, COLLECTION_SLOT.size, [i32Const(0)]),
      ...writeSlot(d, COLLECTION_SLOT.index, [{ op: "ref.null", typeIdx: d.indexTypeIdx }]),
      ...writeSlot(d, COLLECTION_SLOT.filled, [i32Const(0)]),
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
  const typed: Instr[] = [localGet(0), { op: "any.convert_extern" }, { op: "ref.cast", typeIdx: d.collectionTypeIdx }];
  const flags: Instr[] = [...typed, { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: OBJECT_FIELD.flags }];
  return {
    locals: [],
    body: [
      localGet(0),
      { op: "any.convert_extern" },
      { op: "ref.test", typeIdx: d.collectionTypeIdx },
      i32If(testBrand(flags, brand), [i32Const(0)]),
      { op: "i32.eqz" },
      ifEmpty([...incompatible]),
      ...typed,
      { op: "struct.get", typeIdx: d.collectionTypeIdx, fieldIdx: d.firstSlot + COLLECTION_SLOT.size },
      { op: "f64.convert_i32_s" },
      { op: "call", funcIdx: boxNumber },
    ],
  };
}
