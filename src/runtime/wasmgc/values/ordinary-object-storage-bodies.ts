// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { TypeHandle } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, NO_OBJECT, type NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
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
  /** How many fields the program's ordinary object has; omitted, those of an object without optional ones. */
  readonly fieldCount?: number;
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
  readonly tombstoneFlag: number;
}

import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import { NATIVE_OBJECT_INITIAL_CAPACITY } from "../../../shared/contracts/ordinary-record-layout.js";
import { OBJECT_FIELD_COUNT } from "./object-layouts.js";
import { asOrdinaryObject } from "./ordinary-object-descriptor-common.js";

export { NATIVE_OBJECT_INITIAL_CAPACITY };
/** (#7700) The field of an ordinary object that counts its inserted own properties ({@link ordinaryObjectStorageFields}). */
export const ORDINARY_OBJECT_COUNT_FIELD = 2;

/**
 * Initialize the storage fields shared by ordinary objects and their native subtypes, `fieldCount` with the
 * [[Prototype]] before them; `flags` is the word or pushes it. The optional fields start null.
 */
export function ordinaryObjectStorageFields(
  propMapTypeIdx: TypeHandle,
  initialCapacity: number,
  fieldCount: number,
  flags: number | readonly NeutralInstr[] = 0,
): NeutralInstr[] {
  const table: readonly NeutralInstr[] = [
    { op: "i32.const", value: initialCapacity },
    { op: "sequence.new_default", type: propMapTypeIdx },
  ];
  return filledStorageFields(table, 0, fieldCount, flags);
}

/** The same fields of an object whose `table` holds its first `count` properties already (`knownPropertyTable`). */
export const filledStorageFields = (
  table: readonly NeutralInstr[],
  count: number,
  fieldCount: number,
  flags: number | readonly NeutralInstr[],
): NeutralInstr[] => [
  ...table,
  { op: "i32.const", value: count },
  { op: "i32.const", value: 0 }, // tombstones
  ...(typeof flags === "number" ? [{ op: "i32.const", value: flags } as const] : flags),
  { op: "i32.const", value: count }, // nextSeq
  ...emptyOptionalFields(fieldCount),
];

/** The nulls of the optional fields (`OPTIONAL_OBJECT_FIELD`) of an object with `fieldCount` fields. */
export const emptyOptionalFields = (fieldCount: number): NeutralInstr[] =>
  Array.from({ length: fieldCount - OBJECT_FIELD_COUNT }, () => ({ op: "object.null", type: NO_OBJECT }));

/** What the header of a native subtype's allocation reads of its body's operands. */
interface NativeObjectHeaderOperands {
  readonly objectTypeIdx: number;
  readonly mapTypeIdx: TypeHandle;
  /** The subtype's first private slot: how many fields the program's ordinary object has. */
  readonly firstSlot: number;
}

/**
 * (#8114) The ordinary fields of a native subtype's `struct.new`: the [[Prototype]] whose externref `prototype` pushes,
 * then empty storage whose flags are `brand`.
 */
export const nativeObjectHeader = (
  { objectTypeIdx, mapTypeIdx, firstSlot }: NativeObjectHeaderOperands,
  prototype: readonly NeutralInstr[],
  brand?: RealmBrand,
): NeutralInstr[] => [
  ...prototype,
  ...asOrdinaryObject(objectTypeIdx),
  ...ordinaryObjectStorageFields(mapTypeIdx, NATIVE_OBJECT_INITIAL_CAPACITY, firstSlot, brand),
];

/** Canonical storage construction; the compatibility caller keeps the default prototype encoding. */
export function buildOrdinaryObjectCreateBody(resources: OrdinaryObjectCreateResources): NeutralInstr[] {
  const { objectTypeIdx, propMapTypeIdx, initialCapacity, fieldCount = OBJECT_FIELD_COUNT } = resources;
  return [
    { op: "object.null", type: objectTypeIdx },
    ...ordinaryObjectStorageFields(propMapTypeIdx, initialCapacity, fieldCount),
    { op: "record.new", type: objectTypeIdx },
    { op: "value.from_object" },
  ];
}

/** Canonical PropertyKey input; the legacy caller retains its existing coercion prefix. */
export function buildOrdinaryObjectInsertBody(
  resources: OrdinaryObjectInsertResources,
  prepared?: { firstDeletedSlot: number },
): NeutralInstr[] {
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
  const isLive: NeutralInstr[] = [
    { op: "local.get", index: 9 },
    { op: "object.non_null" },
    { op: "record.get", type: propEntryTypeIdx, field: 2 },
    { op: "i32.const", value: FLAG_TOMBSTONE },
    { op: "i32.and" },
    { op: "i32.eqz" },
  ];
  // Zero means no deleted slot. Store slot + 1 so bucket zero is reusable.
  const occupiedMatch: NeutralInstr[] =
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
  const reuseDeletedSlot: NeutralInstr[] =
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
              { op: "record.get", type: objectTypeIdx, field: 3 },
              { op: "i32.const", value: 1 },
              { op: "i32.sub" },
              { op: "record.set", type: objectTypeIdx, field: 3 },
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
    { op: "record.get", type: objectTypeIdx, field: 1 },
    { op: "local.tee", index: 5 },
    { op: "sequence.length" },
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
            { op: "sequence.get", type: propMapTypeIdx },
            { op: "local.tee", index: 9 },
            // empty slot → create new entry here, UNLESS the object is
            // non-extensible (#1472 Phase B Blocker A Half 2). A
            // sealed/preventExtensions/frozen object refuses NEW keys per ES
            // §10.4.7 [[DefineOwnProperty]] extensibility check — sloppy no-op
            // (strict throw deferred to #1473). Updates of existing keys are
            // unaffected (they take the update-in-place branch below). Grows
            // relocate entries without this gate (#7821, #8043).
            { op: "object.is_null" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                // if o.flags & NON_EXTENSIBLE → refuse new key (return)
                { op: "local.get", index: 0 },
                { op: "record.get", type: objectTypeIdx, field: 4 },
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
                ...(prepared ? [{ op: "object.as" as const, type: COMPARABLE_OBJECT }] : []),
                { op: "local.get", index: 2 },
                { op: "local.get", index: 3 },
                { op: "local.get", index: 4 }, // seq (#1837)
                { op: "object.null", type: NONE_HEAP }, // get (#1888 S5) — data path: null
                { op: "object.null", type: NONE_HEAP }, // set (#1888 S5) — data path: null
                { op: "record.new", type: propEntryTypeIdx },
                { op: "sequence.set", type: propMapTypeIdx },
                // o.count++
                { op: "local.get", index: 0 },
                { op: "local.get", index: 0 },
                { op: "record.get", type: objectTypeIdx, field: ORDINARY_OBJECT_COUNT_FIELD },
                { op: "i32.const", value: 1 },
                { op: "i32.add" },
                { op: "record.set", type: objectTypeIdx, field: ORDINARY_OBJECT_COUNT_FIELD },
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
                { op: "object.non_null" },
                { op: "local.get", index: 2 },
                { op: "record.set", type: propEntryTypeIdx, field: 1 },
                { op: "local.get", index: 9 },
                { op: "object.non_null" },
                { op: "local.get", index: 3 },
                { op: "record.set", type: propEntryTypeIdx, field: 2 },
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

/** Visit each occupied, non-deleted slot once, in map order. */
export function scanLivePropertyEntries(
  {
    propMapTypeIdx,
    propEntryTypeIdx,
    tombstoneFlag: FLAG_TOMBSTONE,
  }: Pick<OrdinaryObjectGrowResources, "propMapTypeIdx" | "propEntryTypeIdx" | "tombstoneFlag">,
  { map, cursor, capacity, entry }: { map: number; cursor: number; capacity: number; entry: number },
  liveEntry: NeutralInstr[],
): NeutralInstr[] {
  return [
    { op: "i32.const", value: 0 },
    { op: "local.set", index: cursor },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            { op: "local.get", index: cursor },
            { op: "local.get", index: capacity },
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },

            { op: "local.get", index: map },
            { op: "local.get", index: cursor },
            { op: "sequence.get", type: propMapTypeIdx },
            { op: "local.tee", index: entry },

            { op: "object.is_null" },
            { op: "i32.eqz" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                { op: "local.get", index: entry },
                { op: "object.non_null" },
                { op: "record.get", type: propEntryTypeIdx, field: 2 },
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

            { op: "local.get", index: cursor },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: cursor },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
  ];
}
