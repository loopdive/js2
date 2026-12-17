// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { EQ_HEAP_TYPE } from "./prototype-receiver-bodies.js";
import type { FuncHandle, Instr, TypeHandle } from "../../../wasm/model/instructions.js";
import {
  advanceObjectPropertyProbe,
  buildObjectKeyClassification,
  startObjectPropertyProbe,
  buildObjectKeyMatch,
  type ObjectFindResources,
} from "./object-key-bodies.js";

export interface OrdinaryObjectCreateResources {
  readonly objectTypeIdx: TypeHandle;
  readonly propMapTypeIdx: TypeHandle;
  readonly initialCapacity: number;
}
export interface OrdinaryObjectInsertResources extends ObjectFindResources {
  readonly noneHeap: TypeHandle;
  readonly nonExtensibleFlag: number;
}
export interface OrdinaryObjectGrowResources {
  readonly objectTypeIdx: TypeHandle;
  readonly propMapTypeIdx: TypeHandle;
  readonly propEntryTypeIdx: TypeHandle;
  readonly objInsertIdx: FuncHandle;
  readonly objFindIdx: FuncHandle;
  readonly tombstoneFlag: number;
  readonly accessorFlag: number;
}

import { NATIVE_OBJECT_INITIAL_CAPACITY } from "../../../shared/contracts/ordinary-record-layout.js";
import { asOrdinaryObject } from "./ordinary-object-descriptor-common.js";

export { NATIVE_OBJECT_INITIAL_CAPACITY };
/** (#7700) The field of an ordinary object that counts its inserted own properties ({@link ordinaryObjectStorageFields}). */
export const ORDINARY_OBJECT_COUNT_FIELD = 2;

/** Initialize the storage fields shared by ordinary objects and their native subtypes. */
export function ordinaryObjectStorageFields(propMapTypeIdx: TypeHandle, initialCapacity: number, flags = 0): Instr[] {
  return [
    { op: "i32.const", value: initialCapacity },
    { op: "array.new_default", typeIdx: propMapTypeIdx },
    { op: "i32.const", value: 0 }, // count
    { op: "i32.const", value: 0 }, // tombstones
    { op: "i32.const", value: flags }, // flags
    { op: "i32.const", value: 0 }, // nextSeq
  ];
}

/**
 * (#8114) The ordinary fields of a native subtype's `struct.new`: the [[Prototype]] whose externref `prototype` pushes,
 * then empty storage whose flags are `brand`.
 */
export const nativeObjectHeader = (
  objectTypeIdx: number,
  propMapTypeIdx: TypeHandle,
  prototype: readonly Instr[],
  brand = 0,
): Instr[] => [
  ...prototype,
  ...asOrdinaryObject(objectTypeIdx),
  ...ordinaryObjectStorageFields(propMapTypeIdx, NATIVE_OBJECT_INITIAL_CAPACITY, brand),
];

/** Canonical storage construction; the compatibility caller keeps the default prototype encoding. */
export function buildOrdinaryObjectCreateBody(resources: OrdinaryObjectCreateResources): Instr[] {
  const { objectTypeIdx, propMapTypeIdx, initialCapacity } = resources;
  return [
    { op: "ref.null", typeIdx: objectTypeIdx },
    ...ordinaryObjectStorageFields(propMapTypeIdx, initialCapacity),
    { op: "struct.new", typeIdx: objectTypeIdx },
    { op: "extern.convert_any" },
  ];
}

/** Canonical PropertyKey input; the legacy caller retains its existing coercion prefix. */
export function buildOrdinaryObjectInsertBody(
  resources: OrdinaryObjectInsertResources,
  prepared?: { firstDeletedSlot: number },
): Instr[] {
  const firstDeletedSlot = prepared?.firstDeletedSlot;
  const {
    objectTypeIdx,
    propMapTypeIdx,
    propEntryTypeIdx,
    objHashIdx,
    noneHeap: NONE_HEAP,
    nonExtensibleFlag: OBJ_FLAG_NONEXTENSIBLE,
    tombstoneFlag: FLAG_TOMBSTONE,
  } = resources;
  const keyMatches = buildObjectKeyMatch(resources, 9, 13, 14, 10);
  const isLive: Instr[] = [
    { op: "local.get", index: 9 },
    { op: "ref.as_non_null" },
    { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 2 },
    { op: "i32.const", value: FLAG_TOMBSTONE },
    { op: "i32.and" },
    { op: "i32.eqz" },
  ];
  // Zero means no deleted slot. Store slot + 1 so bucket zero is reusable.
  const occupiedMatch: Instr[] =
    firstDeletedSlot === undefined
      ? [...keyMatches, ...isLive, { op: "i32.and" }]
      : [
          ...isLive,
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: keyMatches,
            else: [
              { op: "local.get", index: firstDeletedSlot },
              { op: "i32.eqz" },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [
                  { op: "local.get", index: 8 },
                  { op: "i32.const", value: 1 },
                  { op: "i32.add" },
                  { op: "local.set", index: firstDeletedSlot },
                ],
              },
              { op: "i32.const", value: 0 },
            ],
          },
        ];
  // Finding an empty bucket proves that no live entry with this key is further along the probe chain.
  const reuseDeletedSlot: Instr[] =
    firstDeletedSlot === undefined
      ? []
      : [
          { op: "local.get", index: firstDeletedSlot },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: firstDeletedSlot },
              { op: "i32.const", value: 1 },
              { op: "i32.sub" },
              { op: "local.set", index: 8 },
              { op: "local.get", index: 0 },
              { op: "local.get", index: 0 },
              { op: "struct.get", typeIdx: objectTypeIdx, fieldIdx: 3 },
              { op: "i32.const", value: 1 },
              { op: "i32.sub" },
              { op: "struct.set", typeIdx: objectTypeIdx, fieldIdx: 3 },
            ],
          },
        ];
  return [
    // (#2866) classify the search key → searchAny(12)/isSym(13)/symId(14)/fkey(10).
    // searchAny is the raw converted key (string OR $Symbol) — it is what gets
    // STORED into `$PropEntry.key`, preserving Symbol identity in the table.
    ...buildObjectKeyClassification(resources, 1, 12, 13, 14, 10),
    // arr = o.props ; cap = arr.len ; mask = cap - 1
    { op: "local.get", index: 0 },
    { op: "struct.get", typeIdx: objectTypeIdx, fieldIdx: 1 },
    { op: "local.tee", index: 5 },
    { op: "array.len" },
    { op: "local.tee", index: 6 },
    { op: "i32.const", value: 1 },
    { op: "i32.sub" },
    { op: "local.set", index: 7 },
    // i = hash(key) & mask
    { op: "local.get", index: 1 },
    ...startObjectPropertyProbe(objHashIdx, 7, 8),
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // e = arr[i]
            { op: "local.get", index: 5 },
            { op: "local.get", index: 8 },
            { op: "array.get", typeIdx: propMapTypeIdx },
            { op: "local.tee", index: 9 },
            // empty slot → create new entry here, UNLESS the object is
            // non-extensible (#1472 Phase B Blocker A Half 2). A
            // sealed/preventExtensions/frozen object refuses NEW keys per ES
            // §10.4.7 [[DefineOwnProperty]] extensibility check — sloppy no-op
            // (strict throw deferred to #1473). Updates of existing keys are
            // unaffected (they take the update-in-place branch below). Grows
            // relocate entries without this gate (#7821, #8043), except the
            // JS-host lane's replay grow ({@link buildOrdinaryObjectGrowBody}).
            { op: "ref.is_null" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // if o.flags & NON_EXTENSIBLE → refuse new key (return)
                { op: "local.get", index: 0 },
                { op: "struct.get", typeIdx: objectTypeIdx, fieldIdx: 4 },
                { op: "i32.const", value: OBJ_FLAG_NONEXTENSIBLE },
                { op: "i32.and" },
                { op: "if", blockType: { kind: "empty" }, then: [{ op: "return" }] },
                // arr[i] = struct.new $PropEntry { searchAny, value, flags, seq,
                //                                   get=null, set=null }  (#2866:
                //   store the raw converted key — $AnyString or $Symbol)
                ...reuseDeletedSlot,
                { op: "local.get", index: 5 },
                { op: "local.get", index: 8 },
                { op: "local.get", index: 12 },
                ...(prepared ? [{ op: "ref.cast" as const, typeIdx: EQ_HEAP_TYPE }] : []),
                { op: "local.get", index: 2 },
                { op: "local.get", index: 3 },
                { op: "local.get", index: 4 }, // seq (#1837)
                { op: "ref.null", typeIdx: NONE_HEAP }, // get (#1888 S5) — data path: null
                { op: "ref.null", typeIdx: NONE_HEAP }, // set (#1888 S5) — data path: null
                { op: "struct.new", typeIdx: propEntryTypeIdx },
                { op: "array.set", typeIdx: propMapTypeIdx },
                // o.count++
                { op: "local.get", index: 0 },
                { op: "local.get", index: 0 },
                { op: "struct.get", typeIdx: objectTypeIdx, fieldIdx: ORDINARY_OBJECT_COUNT_FIELD },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "struct.set", typeIdx: objectTypeIdx, fieldIdx: ORDINARY_OBJECT_COUNT_FIELD },
                { op: "return" },
              ],
            },
            // occupied + LIVE + key matches → update in place  (#2866 key_match)
            ...occupiedMatch,
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // e.value = value ; e.flags = flags ; return (update in place,
                // seq untouched — first-insertion order preserved per #1837)
                { op: "local.get", index: 9 },
                { op: "ref.as_non_null" },
                { op: "local.get", index: 2 },
                { op: "struct.set", typeIdx: propEntryTypeIdx, fieldIdx: 1 },
                { op: "local.get", index: 9 },
                { op: "ref.as_non_null" },
                { op: "local.get", index: 3 },
                { op: "struct.set", typeIdx: propEntryTypeIdx, fieldIdx: 2 },
                { op: "return" },
              ],
            },
            // collision → i = (i + 1) & mask ; loop
            ...advanceObjectPropertyProbe(8, 7),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}

/**
 * JS-host (gc) lane only: rehash by replaying live entries through `__obj_insert`.
 * Preserves entry order and both accessor halves; replacing props invalidates caches.
 * It loses every entry of a non-extensible object (the insert refuses new keys),
 * which the no-host targets avoid with `buildOrdinaryObjectGrowDefinition`. Owner
 * decision 2026-12-16 (#8043): gc keeps this body, byte-identical, until the
 * JS-host lane is retired; delete it then.
 */
export function buildOrdinaryObjectGrowBody(resources: OrdinaryObjectGrowResources): Instr[] {
  const {
    objectTypeIdx,
    propMapTypeIdx,
    propEntryTypeIdx,
    objInsertIdx,
    objFindIdx,
    accessorFlag: FLAG_ACCESSOR,
  } = resources;
  return [
    // (#3673 round 21) No generation bump: a grow REPLACES `o.props`, and
    // every per-key cache hit `ref.eq`s the stored props array against the
    // live one — the replacement itself invalidates exactly this object's
    // cached entries.
    // old = o.props ; oldLen = old.len ; newCap = oldLen * 2
    { op: "local.get", index: 0 },
    { op: "struct.get", typeIdx: objectTypeIdx, fieldIdx: 1 },
    { op: "local.tee", index: 1 },
    { op: "array.len" },
    { op: "local.tee", index: 4 },
    { op: "i32.const", value: 2 },
    { op: "i32.mul" },
    { op: "local.set", index: 2 },
    // o.props = new $PropMap[newCap] ; o.count = 0 ; o.tombstones = 0
    { op: "local.get", index: 0 },
    { op: "local.get", index: 2 },
    { op: "array.new_default", typeIdx: propMapTypeIdx },
    { op: "struct.set", typeIdx: objectTypeIdx, fieldIdx: 1 },
    { op: "local.get", index: 0 },
    { op: "i32.const", value: 0 },
    { op: "struct.set", typeIdx: objectTypeIdx, fieldIdx: ORDINARY_OBJECT_COUNT_FIELD },
    { op: "local.get", index: 0 },
    { op: "i32.const", value: 0 },
    { op: "struct.set", typeIdx: objectTypeIdx, fieldIdx: 3 },
    ...scanLivePropertyEntries(resources, [
      // __obj_insert(o, extern.convert_any(e.key), e.value,
      // e.flags, e.seq) — PRESERVE the original seq across the
      // rehash so insertion order survives a resize (#1837)
      { op: "local.get", index: 0 },
      { op: "local.get", index: 5 },
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 0 },
      { op: "extern.convert_any" },
      { op: "local.get", index: 5 },
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 1 },
      { op: "local.get", index: 5 },
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 2 },
      { op: "local.get", index: 5 },
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 3 }, // seq
      { op: "call", funcIdx: objInsertIdx },
      // __obj_insert preserves the common key/value/flags/seq
      // fields but initializes accessor halves to null. During
      // a rehash that would silently turn every existing
      // accessor into a getter-less/setter-less property. Find
      // the freshly inserted entry and copy both live halves.
      { op: "local.get", index: 5 },
      { op: "ref.as_non_null" },
      { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 2 },
      { op: "i32.const", value: FLAG_ACCESSOR },
      { op: "i32.and" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          { op: "local.get", index: 0 },
          { op: "local.get", index: 5 },
          { op: "ref.as_non_null" },
          { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 0 },
          { op: "extern.convert_any" },
          { op: "call", funcIdx: objFindIdx },
          { op: "local.tee", index: 6 },
          { op: "ref.is_null" },
          { op: "i32.eqz" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 6 },
              { op: "ref.as_non_null" },
              { op: "local.get", index: 5 },
              { op: "ref.as_non_null" },
              { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 4 },
              { op: "struct.set", typeIdx: propEntryTypeIdx, fieldIdx: 4 },
              { op: "local.get", index: 6 },
              { op: "ref.as_non_null" },
              { op: "local.get", index: 5 },
              { op: "ref.as_non_null" },
              { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 5 },
              { op: "struct.set", typeIdx: propEntryTypeIdx, fieldIdx: 5 },
            ],
          },
        ],
      },
    ]),
  ];
}

/** Both grow layouts reserve old table (1), index (3), length (4) and current entry (5). */
export function scanLivePropertyEntries(
  {
    propMapTypeIdx,
    propEntryTypeIdx,
    tombstoneFlag: FLAG_TOMBSTONE,
  }: Pick<OrdinaryObjectGrowResources, "propMapTypeIdx" | "propEntryTypeIdx" | "tombstoneFlag">,
  liveEntry: Instr[],
): Instr[] {
  return [
    // for i in 0..oldLen: replay live entries
    { op: "i32.const", value: 0 },
    { op: "local.set", index: 3 },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: 3 },
            { op: "local.get", index: 4 },
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            // e = old[i]
            { op: "local.get", index: 1 },
            { op: "local.get", index: 3 },
            { op: "array.get", typeIdx: propMapTypeIdx },
            { op: "local.tee", index: 5 },
            // if e != null && !(e.flags & TOMBSTONE): re-insert
            { op: "ref.is_null" },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: 5 },
                { op: "ref.as_non_null" },
                { op: "struct.get", typeIdx: propEntryTypeIdx, fieldIdx: 2 },
                { op: "i32.const", value: FLAG_TOMBSTONE },
                { op: "i32.and" },
                { op: "i32.eqz" },
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: liveEntry,
                },
              ],
            },
            // i++
            { op: "local.get", index: 3 },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: 3 },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}
