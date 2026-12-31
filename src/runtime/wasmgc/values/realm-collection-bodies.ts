// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The storage of a keyed collection (§24.1-24.4), the bodies of `js.object.collection-*`. A collection is an
 * ordinary object with private slots: its keys and its values, two vectors appended in insertion order, the count of its
 * live entries and (#8482) of the removed ones before the first live, and the hash index of its entries
 * (`collection-index-bodies.ts`). A removed entry stays in place with a tombstone as its key (the keys vector itself,
 * which is no program value). (#9486) Once most entries are removed ones, the live ones move together, and their indices
 * change (`collection-compaction-bodies.ts`): an iteration remembers a place between entries, not an index. (#9273) A
 * collection without values of its own (a Set) has the one vector as both. Keys are compared by SameValue: the caller
 * canonicalizes -0.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import type { FuncHandle, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  buildIndexAddDefinition,
  findIndexed,
  indexLastEntry,
  indexLastEntryLocals,
  type CollectionIndexOperands,
  type IndexedCollection,
} from "./collection-index-bodies.js";
import {
  buildCompactionDefinition,
  indexAtPlace,
  indexAtPlaceLocals,
  placeAfter,
  VECTOR_FIELD,
  type CompactedCollection,
} from "./collection-compaction-bodies.js";
import {
  counterLoopInstrs,
  i32Const,
  i32If,
  i32Local,
  ifEmpty,
  localGet,
  localSet,
  localTee,
  nullableRef,
} from "./emit-idioms.js";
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
  dropped: 7,
  places: 8,
} as const);
/** So many removed entries never make the live ones move. */
const TOLERATED_REMOVED = 32;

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
  readonly compact: FuncHandle;
  readonly push: FuncHandle;
  readonly sameValue: FuncHandle;
}

/** What a body needs to read and write the slots and the entries. */
type CollectionLayout = Pick<
  CollectionOperands,
  "collectionTypeIdx" | "firstSlot" | "vectorTypeIdx" | "vectorArrayTypeIdx" | "indexTypeIdx"
> & {
  /** The local that has the collection already cast, where a body has one ({@link castOnce}). */
  readonly typed?: number;
};

const COLLECTION = 0;

/** The collection in param 0, cast. */
const collection = (d: CollectionLayout): NeutralInstr[] =>
  d.typed === undefined
    ? [localGet(COLLECTION), { op: "value.to_object" }, { op: "object.as", type: d.collectionTypeIdx }]
    : [localGet(d.typed)];
/** The body `build` makes for `d` with the collection cast once, into the new local after `locals` and `params`. */
function castOnce(
  d: CollectionOperands,
  params: number,
  locals: LocalDef[],
  build: (d: CollectionOperands & CollectionLayout) => NeutralInstr[],
): SourceObjectDefinition {
  const typed = params + locals.length;
  return {
    locals: [...locals, { name: "typed", type: nullableRef(d.collectionTypeIdx) }],
    body: [...collection(d), localSet(typed), ...build({ ...d, typed })],
  };
}
const vectorData = (d: CollectionLayout, slot: number): NeutralInstr[] => [
  ...readSlot(d, slot),
  { op: "record.get", type: d.vectorTypeIdx, field: VECTOR_FIELD.data },
];
const readSlot = (d: CollectionLayout, slot: number): NeutralInstr[] => [
  ...collection(d),
  { op: "record.get", type: d.collectionTypeIdx, field: d.firstSlot + slot },
];
const writeSlot = (d: CollectionLayout, slot: number, value: NeutralInstr[]): NeutralInstr[] => [
  ...collection(d),
  ...value,
  { op: "record.set", type: d.collectionTypeIdx, field: d.firstSlot + slot },
];
/** The number of entries the vectors have, live or removed. */
const used = (d: CollectionLayout): NeutralInstr[] => [
  ...readSlot(d, COLLECTION_SLOT.keys),
  { op: "record.get", type: d.vectorTypeIdx, field: VECTOR_FIELD.length },
];
const keyAt = (d: CollectionLayout, index: NeutralInstr[]): NeutralInstr[] => [
  ...vectorData(d, COLLECTION_SLOT.keys),
  ...index,
  { op: "sequence.get", type: d.vectorArrayTypeIdx },
];
/** Whether the entry at the index `index` pushes is live: its key is no tombstone. */
const isLive = (d: CollectionLayout, index: NeutralInstr[]): NeutralInstr[] => [
  ...keyAt(d, index),
  { op: "value.to_object" },
  { op: "object.is", type: d.vectorTypeIdx },
  { op: "i32.eqz" },
];
const tombstone = (d: CollectionOperands): NeutralInstr[] => [
  ...readSlot(d, COLLECTION_SLOT.keys),
  { op: "value.from_object" },
];
/** Store `value` at the i32 local `index` of the vector in the slot `slot`. */
const store = (d: CollectionOperands, slot: number, index: number, value: NeutralInstr[]): NeutralInstr[] => [
  ...vectorData(d, slot),
  localGet(index),
  ...value,
  { op: "sequence.set", type: d.vectorArrayTypeIdx },
];
/** Add `delta` to the count of live entries. */
const resize = (d: CollectionOperands, delta: number): NeutralInstr[] =>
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
/** The collection as its compaction sees it. */
const compacted = (d: CollectionLayout): CompactedCollection => ({
  ...indexed(d),
  vectorTypeIdx: d.vectorTypeIdx,
  vectorArrayTypeIdx: d.vectorArrayTypeIdx,
  indexTypeIdx: d.indexTypeIdx,
  vectors: [COLLECTION_SLOT.keys, COLLECTION_SLOT.values].map((slot) => readSlot(d, slot)),
  dropped: readSlot(d, COLLECTION_SLOT.dropped),
  places: readSlot(d, COLLECTION_SLOT.places),
  setFirst: (value) => writeSlot(d, COLLECTION_SLOT.first, value),
  setDropped: (value) => writeSlot(d, COLLECTION_SLOT.dropped, value),
  setPlaces: (value) => writeSlot(d, COLLECTION_SLOT.places, value),
});
/** `body` for a collection whose entries have values of their own. */
const whereKeyed = (d: CollectionLayout, body: NeutralInstr[]): NeutralInstr[] => [
  ...readSlot(d, COLLECTION_SLOT.keys),
  ...readSlot(d, COLLECTION_SLOT.values),
  { op: "object.same" },
  ifEmpty([], body),
];
/** `for (; index < used; index++) body`, where `body` may leave the function. */
const scan = (d: CollectionOperands, index: number, body: NeutralInstr[]): NeutralInstr[] =>
  counterLoopInstrs<NeutralInstr>({ i: index, bound: used(d), body });
const toIndex = (param: number, local: number): NeutralInstr[] => [
  localGet(param),
  { op: "i32.trunc_sat_f64_s" },
  localSet(local),
];
const answerIndex = (local: number): NeutralInstr[] => [localGet(local), { op: "f64.convert_i32_s" }, { op: "return" }];
/** Whether more than half of the entries, and more than a few, are removed ones. */
const mostAreRemoved = (d: CollectionOperands): NeutralInstr[] => [
  ...used(d),
  ...readSlot(d, COLLECTION_SLOT.size),
  i32Const(1),
  { op: "i32.shl" },
  { op: "i32.sub" },
  i32Const(TOLERATED_REMOVED),
  { op: "i32.gt_s" },
];
const compact = (d: CollectionOperands): NeutralInstr[] => [localGet(COLLECTION), { op: "call", funcIdx: d.compact }];
const NONE: NeutralInstr = { op: "f64.const", value: -1 };

/** A new, empty vector as its typed reference. */
const newVector = (d: CollectionOperands): NeutralInstr[] => [
  { op: "call", funcIdx: d.newVector },
  { op: "value.to_object" },
  { op: "object.as", type: d.vectorTypeIdx },
];

/** One kind of collection: what pushes its [[Prototype]], an ordinary object's externref, and its brand. */
export interface CreatedCollection {
  readonly selector: number;
  readonly prototype: readonly NeutralInstr[];
  readonly brand: RealmBrand;
  /** Its entries have values of their own. */
  readonly keyed: boolean;
}

/** `(kind) -> collection`: a new, empty one of the one of `kinds` whose selector `kind` is, else the last. */
export function buildCollectionCreate(
  d: CollectionOperands,
  kinds: readonly CreatedCollection[],
): SourceObjectDefinition {
  const SHARED_VECTOR = 1;
  const create = ({ prototype, brand, keyed }: CreatedCollection): NeutralInstr[] => [
    ...nativeObjectHeader(d, prototype, brand),
    ...newVector(d),
    ...(keyed ? newVector(d) : [localTee(SHARED_VECTOR), localGet(SHARED_VECTOR)]),
    i32Const(0),
    i32Const(0),
    { op: "object.null", type: d.indexTypeIdx },
    i32Const(0),
    i32Const(0),
    i32Const(0),
    { op: "object.null", type: d.indexTypeIdx },
    { op: "record.new", type: d.collectionTypeIdx },
    { op: "value.from_object" },
  ];
  const [last, ...earlier] = [...kinds].reverse();
  const externref: ValType = { kind: "externref" };
  return {
    locals: [{ name: "vector", type: { kind: "ref_null", typeIdx: d.vectorTypeIdx } }],
    body: earlier.reduce(
      (otherwise, kind): NeutralInstr[] => [
        localGet(0),
        i32Const(kind.selector),
        { op: "i32.eq" },
        { op: "if", blockType: { kind: "val", type: externref }, then: create(kind), else: otherwise },
      ],
      create(last!),
    ),
  };
}

/**
 * `(collection, key) -> index`: the live entry whose key is SameValue to `key`. Where there is none, a negative number,
 * {@link buildCollectionPut}'s operand for a new entry: -1 less the key's unsigned hash, which is 0 without an index.
 */
export function buildCollectionFind(d: CollectionOperands): SourceObjectDefinition {
  const [KEY, INDEX, TABLE, HASH, AT, COMPARABLE, ENTRY] = [1, 2, 3, 4, 5, 6, 7] as const;
  // A tombstone equals no key. The same reference is the same key, which spares most keys the comparison.
  const equals: NeutralInstr[] = [
    ...keyAt(d, [localGet(INDEX)]),
    { op: "value.to_object" },
    localTee(ENTRY),
    { op: "object.is", type: COMPARABLE_OBJECT },
    localGet(COMPARABLE),
    { op: "object.is_null" },
    { op: "i32.eqz" },
    { op: "i32.and" },
    i32If(
      [localGet(ENTRY), { op: "object.as", type: COMPARABLE_OBJECT }, localGet(COMPARABLE), { op: "object.same" }],
      [i32Const(0)],
    ),
    i32If(
      [i32Const(1)],
      [localGet(ENTRY), { op: "value.from_object" }, localGet(KEY), { op: "call", funcIdx: d.sameValue }],
    ),
  ];
  const found = answerIndex(INDEX);
  return {
    locals: [
      i32Local("index"),
      { name: "table", type: { kind: "ref_null", typeIdx: d.indexTypeIdx } },
      i32Local("hash"),
      i32Local("at"),
      { name: "comparable", type: { kind: "eqref" } },
      { name: "entry", type: { kind: "anyref" } },
    ],
    body: [
      localGet(KEY),
      { op: "value.to_object" },
      localTee(ENTRY),
      { op: "object.is", type: COMPARABLE_OBJECT },
      ifEmpty([localGet(ENTRY), { op: "object.as", type: COMPARABLE_OBJECT }, localSet(COMPARABLE)]),
      ...readSlot(d, COLLECTION_SLOT.index),
      localTee(TABLE),
      { op: "object.is_null" },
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

/** {@link buildCompactionDefinition} for a collection. */
export const buildCollectionCompact = (d: CollectionLayout): SourceObjectDefinition =>
  buildCompactionDefinition(compacted(d));

/**
 * `(collection, place) -> index`: the first live entry behind `place`, or -1. The place 0 is before every entry;
 * {@link buildCollectionAfter} answers the others.
 */
export function buildCollectionNext(d: CollectionOperands): SourceObjectDefinition {
  const [PLACE, INDEX] = [2, 3] as const;
  const locals = [i32Local("place"), i32Local("index"), ...indexAtPlaceLocals(d)];
  return castOnce(d, 2, locals, (d) => {
    const first = readSlot(d, COLLECTION_SLOT.first);
    return [
      localGet(1),
      { op: "i32.trunc_sat_f64_u" },
      localTee(PLACE),
      ifEmpty(indexAtPlace(compacted(d), PLACE, INDEX, INDEX + 1)),
      localGet(INDEX),
      ...first,
      { op: "i32.lt_s" },
      ifEmpty([...first, localSet(INDEX)]),
      ...scan(d, INDEX, [...isLive(d, [localGet(INDEX)]), ifEmpty(answerIndex(INDEX))]),
      NONE,
    ];
  });
}

/** `(collection, index) -> place`: the place right behind the entry `index`. It stays right when entries move. */
export function buildCollectionAfter(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  return castOnce(d, 2, [i32Local("index")], (d) => [
    ...toIndex(1, INDEX),
    ...placeAfter(compacted(d), INDEX),
    { op: "f64.convert_i32_u" },
  ]);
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
      { op: "sequence.get", type: d.vectorArrayTypeIdx },
    ],
  };
}

/**
 * `(collection, index, key, value)`: `value` into the entry `index`, or a new entry of `key` for a negative one, which
 * is what {@link buildCollectionFind} answered for `key` with the collection unchanged since. A collection without
 * values takes its key as `value`, too.
 */
export function buildCollectionPut(d: CollectionOperands): SourceObjectDefinition {
  const [INDEX, HASH] = [4, 5] as const;
  const locals = [i32Local("index"), i32Local("hash"), ...indexLastEntryLocals(d)];
  return castOnce(d, 4, locals, (d) => {
    const append = (slot: number, value: number): NeutralInstr[] => [
      ...readSlot(d, slot),
      { op: "value.from_object" },
      localGet(value),
      { op: "call", funcIdx: d.push },
    ];
    // The key comes last, since it makes the entry. If the stack ends between the two, the values are one longer than the
    // keys, so the next entry cuts them to the same length first.
    const valueOfNext: NeutralInstr[] = [
      ...readSlot(d, COLLECTION_SLOT.values),
      ...used(d),
      { op: "record.set", type: d.vectorTypeIdx, field: VECTOR_FIELD.length },
      ...append(COLLECTION_SLOT.values, 3),
    ];
    return [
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
      ...mostAreRemoved(d),
      ifEmpty(compact(d)),
      ...whereKeyed(d, valueOfNext),
      ...append(COLLECTION_SLOT.keys, 2),
      ...resize(d, 1),
      ...indexLastEntry(d, indexed(d), HASH, HASH + 1),
    ];
  });
}

/** `(collection, index)`: remove the live entry `index`; where it was the first, the next live one is. */
export function buildCollectionRemove(d: CollectionOperands): SourceObjectDefinition {
  const INDEX = 2;
  return {
    locals: [i32Local("index")],
    body: [
      ...toIndex(1, INDEX),
      // The tombstone first: the stack may end before the value goes.
      ...store(d, COLLECTION_SLOT.keys, INDEX, tombstone(d)),
      ...resize(d, -1),
      ...whereKeyed(d, store(d, COLLECTION_SLOT.values, INDEX, [{ op: "value.null" }])),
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
export const buildCollectionClear = (d: CollectionOperands): SourceObjectDefinition => ({
  locals: [],
  body: [
    ...writeSlot(d, COLLECTION_SLOT.first, used(d)),
    ...writeSlot(d, COLLECTION_SLOT.size, [i32Const(0)]),
    ...compact(d),
  ],
});

/**
 * The `size` getter `(this) -> number` of the collection whose brand is `brand` (§24.1.3.10, §24.2.3.9): the count of
 * live entries; `incompatible` for any other receiver.
 */
export function buildCollectionSize(
  d: Pick<CollectionOperands, "collectionTypeIdx" | "firstSlot">,
  brand: RealmBrand,
  boxNumber: FuncHandle,
  incompatible: readonly NeutralInstr[],
): SourceObjectDefinition {
  const typed: NeutralInstr[] = [
    localGet(0),
    { op: "value.to_object" },
    { op: "object.as", type: d.collectionTypeIdx },
  ];
  const flags: NeutralInstr[] = [...typed, { op: "record.get", type: d.collectionTypeIdx, field: OBJECT_FIELD.flags }];
  return {
    locals: [],
    body: [
      localGet(0),
      { op: "value.to_object" },
      { op: "object.is", type: d.collectionTypeIdx },
      i32If(testBrand(flags, brand), [i32Const(0)]),
      { op: "i32.eqz" },
      ifEmpty([...incompatible]),
      ...typed,
      { op: "record.get", type: d.collectionTypeIdx, field: d.firstSlot + COLLECTION_SLOT.size },
      { op: "f64.convert_i32_s" },
      { op: "call", funcIdx: boxNumber },
    ],
  };
}
