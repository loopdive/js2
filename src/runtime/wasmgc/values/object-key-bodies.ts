// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { NAME_HASH } from "../../../shared/contracts/ordinary-record-layout.js";
import type { FuncHandle, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import { COMPARABLE_OBJECT, type NeutralInstr, SMALL_INTEGER } from "../../../wasm/model/neutral-instructions.js";
import { blockLoop, whileLoopInstrs } from "./emit-idioms.js";
import { PROP_ENTRY_FIELD } from "./object-layouts.js";
import { HASHED_STRING_HASH_FIELD, HASHED_STRING_SLOT_HINT_FIELD } from "./string-layouts.js";

/** Already-reserved string/key coordinates. This module neither allocates nor looks up resources. */
export interface ObjectKeyResources {
  readonly anyStrTypeIdx: TypeHandle;
  readonly nativeStrTypeIdx: TypeHandle;
  readonly nativeStrRef: ValType;
  readonly strDataTypeIdx: TypeHandle;
  readonly symbolTypeIdx: TypeHandle;
  readonly symbolKeysEnabled: boolean;
  readonly strFlattenIdx: FuncHandle;
  readonly strEqualsIdx: FuncHandle;
}
export interface ObjectHashResources extends Omit<ObjectKeyResources, "strEqualsIdx"> {
  readonly hashedStrTypeIdx: TypeHandle;
  readonly nativeFirst: boolean;
}
export interface ObjectFindResources extends ObjectKeyResources {
  readonly objectTypeIdx: TypeHandle;
  readonly propMapTypeIdx: TypeHandle;
  readonly propEntryTypeIdx: TypeHandle;
  readonly keyEqualsIdx: FuncHandle;
  readonly objHashIdx: FuncHandle;
  readonly tombstoneFlag: number;
  /** Prepared standalone can try an interned key's previous slot in the current table. */
  readonly slotHintStringTypeIdx?: TypeHandle;
  /** (#8536) The array type and the search `(object, key) -> entry` that answers for an array whose table has no such key. */
  readonly arrays?: { readonly typeIdx: TypeHandle; readonly find: FuncHandle };
}

/** The registered prefix remains mutable until the legacy caller installs its late arm. */
export function buildObjectPropertyKeyPrefix(resources: {
  readonly anyStrTypeIdx: TypeHandle;
  readonly boxNumTypeIdx: TypeHandle;
  readonly unboxNumberIdx: FuncHandle;
  readonly numToStringIdx: FuncHandle;
}): NeutralInstr[] {
  const { anyStrTypeIdx, boxNumTypeIdx, unboxNumberIdx, numToStringIdx } = resources;
  return [
    // any = any.convert_extern(key)
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    { op: "local.tee", index: 1 },
    // if (ref.test $AnyString any) return key unchanged
    { op: "object.is", type: anyStrTypeIdx },
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [{ op: "local.get", index: 0 }, { op: "return" }],
    },
    // else if (boxed number) return number_toString(__unbox_number(key))
    ...(boxNumTypeIdx >= 0
      ? ([
          { op: "local.get", index: 1 },
          { op: "object.is", type: boxNumTypeIdx },
          // (#3673) …or an i31-boxed small int (unbox helper handles both).
          { op: "local.get", index: 1 },
          { op: "object.is", type: SMALL_INTEGER },
          { op: "i32.or" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 0 },
              { op: "call", funcIdx: unboxNumberIdx },
              { op: "call", funcIdx: numToStringIdx },
              { op: "return" },
            ],
          },
        ] satisfies NeutralInstr[])
      : []),
    // #2042 R2 — object-key arm. A computed access with an OBJECT key
    // (`obj[{valueOf:()=>2}]`) reaches here as a `$Object` externref; the
    // downstream `ref.cast $AnyString` in `__obj_find`/`__obj_hash` then traps
    // ("illegal cast"). Run the object through `__extern_toString` (§7.1.1
    // ToPrimitive(string) → ToString — the same canonical ToString used by
    // `String(x)` / template literals), yielding the canonical string key.
    // `__extern_toString` is registered LATER in this same `ensureObjectRuntime`
    // pass, so the call is spliced in below once its funcIdx is known (the body
    // array is held by reference in `mod.functions`). The splice goes BEFORE
    // the unchanged-fallthrough so non-object opaque keys (Symbols) still
    // pass through untouched.
    // <<R2-OBJECT-ARM-SPLICE>>
    // else return key unchanged (Symbol / opaque — preserve existing behaviour)
    { op: "local.get", index: 0 },
  ];
}

export function prependObjectKeyCoercion(
  toPropertyKeyIdx: FuncHandle | undefined,
  keyParamIdx: number,
  body: NeutralInstr[],
): NeutralInstr[] {
  return toPropertyKeyIdx === undefined
    ? body
    : [
        { op: "local.get", index: keyParamIdx },
        { op: "call", funcIdx: toPropertyKeyIdx },
        { op: "local.set", index: keyParamIdx },
        ...body,
      ];
}

/** Preserve both cached-hash mutations and the native-first no-Symbol stack shape. */
export function buildObjectHashBody(resources: ObjectHashResources): NeutralInstr[] {
  const {
    anyStrTypeIdx,
    nativeStrTypeIdx,
    nativeStrRef,
    strDataTypeIdx,
    hashedStrTypeIdx,
    symbolTypeIdx,
    symbolKeysEnabled,
    nativeFirst,
    strFlattenIdx,
  } = resources;
  return [
    // (#2866) keyAny = any.convert_extern(key). A Symbol key hashes by its i32
    // identity id (consistent with `__key_equals`'s id-compare); a string key
    // takes the FNV-1a path below. The two hash spaces may collide — open
    // addressing resolves any collision via `__key_equals`, so that is benign.
    { op: "local.get", index: 0 },
    { op: "value.to_object" },
    // The standalone Symbol discriminator consumes the value left by tee.
    // Native-first JS deliberately has no Symbol carrier yet, so store
    // without leaving an otherwise-unconsumed anyref on the stack. Preserve
    // the compatibility lane's historical instruction stream exactly.
    {
      op: !symbolKeysEnabled && nativeFirst ? "local.set" : "local.tee",
      index: 7,
    },
    ...(symbolKeysEnabled
      ? ([
          { op: "object.is", type: symbolTypeIdx },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 7 },
              { op: "object.as", type: symbolTypeIdx },
              { op: "record.get", type: symbolTypeIdx, field: 0 }, // $Symbol.id
              { op: "i32.const", value: 0x7fffffff },
              { op: "i32.and" },
              { op: "return" },
            ],
          },
        ] satisfies NeutralInstr[])
      : []),
    // str = flat key, or flatten(cast<$AnyString>(keyAny)) for a rope. The
    // dynamic object path overwhelmingly receives an already-flat slice;
    // inline flatten's first discriminator so that case avoids a helper call.
    { op: "local.get", index: 7 },
    { op: "object.as", type: anyStrTypeIdx },
    { op: "local.tee", index: 8 },
    { op: "object.is", type: nativeStrTypeIdx },
    {
      op: "if",
      blockType: { kind: "val", type: nativeStrRef },
      then: [
        { op: "local.get", index: 8 },
        { op: "object.as", type: nativeStrTypeIdx },
      ],
      else: [{ op: "local.get", index: 8 }, { op: "object.non_null" }, { op: "call", funcIdx: strFlattenIdx }],
    },
    { op: "local.tee", index: 1 },
    // (#3673 round 9) Cached-hash fast path: interned literal keys carry a
    // compile-time-baked FNV hash in the `$HashedString` subtype's field 3
    // (0 = uncomputed; else masked hash | sign bit). Most $Object probes use
    // constant keys, so this turns the O(len) FNV walk into one struct.get.
    ...(hashedStrTypeIdx >= 0
      ? ([
          { op: "object.is", type: hashedStrTypeIdx },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 1 },
              { op: "object.as", type: hashedStrTypeIdx },
              { op: "record.get", type: hashedStrTypeIdx, field: HASHED_STRING_HASH_FIELD },
              { op: "local.tee", index: 6 },
              {
                op: "if",
                blockType: { kind: "empty" },
                then: [
                  { op: "local.get", index: 6 },
                  { op: "i32.const", value: 0x7fffffff },
                  { op: "i32.and" },
                  { op: "return" },
                ],
              },
            ],
          },
          { op: "local.get", index: 1 },
        ] satisfies NeutralInstr[])
      : []),
    // len = str.len ; off = str.off ; data = str.data
    { op: "record.get", type: nativeStrTypeIdx, field: 0 },
    { op: "local.set", index: 3 },
    { op: "local.get", index: 1 },
    { op: "record.get", type: nativeStrTypeIdx, field: 1 },
    { op: "local.set", index: 4 },
    { op: "local.get", index: 1 },
    { op: "record.get", type: nativeStrTypeIdx, field: 2 },
    { op: "local.set", index: 2 },
    // A one-code-unit transient key has no cache slot to populate and does
    // not need the generic counted loop. Cookie-style parsers commonly
    // materialize exactly this shape from `slice(start, end)` before a
    // dynamic object probe, so fold the single FNV step directly.
    { op: "local.get", index: 3 },
    { op: "i32.const", value: 1 },
    { op: "i32.eq" },
    ...(hashedStrTypeIdx >= 0
      ? ([
          { op: "local.get", index: 1 },
          { op: "object.is", type: hashedStrTypeIdx },
          { op: "i32.eqz" },
          { op: "i32.and" },
        ] satisfies NeutralInstr[])
      : []),
    {
      op: "if",
      blockType: { kind: "empty" },
      then: [
        { op: "i32.const", value: NAME_HASH.offset },
        { op: "local.get", index: 2 },
        { op: "local.get", index: 4 },
        { op: "sequence.get_unsigned", type: strDataTypeIdx },
        { op: "i32.xor" },
        { op: "i32.const", value: NAME_HASH.prime },
        { op: "i32.mul" },
        { op: "i32.const", value: 0x7fffffff },
        { op: "i32.and" },
        { op: "return" },
      ],
    },
    // h = NAME_HASH.offset ; i = 0
    { op: "i32.const", value: NAME_HASH.offset },
    { op: "local.set", index: 6 },
    { op: "i32.const", value: 0 },
    { op: "local.set", index: 5 },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // if i >= len break
            { op: "local.get", index: 5 },
            { op: "local.get", index: 3 },
            { op: "i32.ge_u" },
            { op: "br_if", depth: 1 },
            // h = (h ^ data[off + i]) * NAME_HASH.prime
            { op: "local.get", index: 6 },
            { op: "local.get", index: 2 },
            { op: "local.get", index: 4 },
            { op: "local.get", index: 5 },
            { op: "i32.add" },
            { op: "sequence.get_unsigned", type: strDataTypeIdx },
            { op: "i32.xor" },
            { op: "i32.const", value: NAME_HASH.prime },
            { op: "i32.mul" },
            { op: "local.set", index: 6 },
            // i++
            { op: "local.get", index: 5 },
            { op: "i32.const", value: 1 },
            { op: "i32.add" },
            { op: "local.set", index: 5 },
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    // (#3673 round 9) Cache write-back: a `$HashedString` probe key (a
    // flatten-memoized flat copy) stores `(h & mask) | signbit` so its next
    // probe takes the fast path above. Interned literals never reach here
    // (their baked hash short-circuits).
    ...(hashedStrTypeIdx >= 0
      ? ([
          { op: "local.get", index: 1 },
          { op: "object.is", type: hashedStrTypeIdx },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: 1 },
              { op: "object.as", type: hashedStrTypeIdx },
              { op: "local.get", index: 6 },
              { op: "i32.const", value: 0x7fffffff },
              { op: "i32.and" },
              { op: "i32.const", value: NAME_HASH.computed },
              { op: "i32.or" },
              { op: "record.set", type: hashedStrTypeIdx, field: HASHED_STRING_HASH_FIELD },
            ],
          },
        ] satisfies NeutralInstr[])
      : []),
    // return h & 0x7fffffff  (non-negative; masking happens at call sites too)
    { op: "local.get", index: 6 },
    { op: "i32.const", value: 0x7fffffff },
    { op: "i32.and" },
  ];
}

export function buildObjectKeyEqualsBody(resources: ObjectKeyResources, flattenStoredKey = true): NeutralInstr[] {
  const { anyStrTypeIdx, symbolTypeIdx, strFlattenIdx, strEqualsIdx } = resources;
  return [
    { op: "local.get", index: 1 }, // searchIsSym
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        // symbol search: ref.test $Symbol(storedKey) && id == searchSymId
        { op: "local.get", index: 0 },
        { op: "object.is", type: symbolTypeIdx },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [
            { op: "local.get", index: 0 },
            { op: "object.as", type: symbolTypeIdx },
            { op: "record.get", type: symbolTypeIdx, field: 0 },
            { op: "local.get", index: 2 }, // searchSymId
            { op: "i32.eq" },
          ],
          else: [{ op: "i32.const", value: 0 }],
        },
      ],
      else: [
        // A string search never matches a stored Symbol.
        { op: "local.get", index: 0 },
        { op: "object.is", type: anyStrTypeIdx },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [
            { op: "local.get", index: 0 },
            { op: "object.as", type: anyStrTypeIdx },
            ...(flattenStoredKey ? ([{ op: "call", funcIdx: strFlattenIdx }] satisfies NeutralInstr[]) : []),
            { op: "local.get", index: 3 }, // fkey (ref_null $NativeString)
            { op: "object.non_null" },
            { op: "call", funcIdx: strEqualsIdx },
          ],
          else: [{ op: "i32.const", value: 0 }],
        },
      ],
    },
  ];
}

export function buildObjectKeyClassification(
  resources: ObjectKeyResources,
  keyParamIdx: number,
  searchAnyLocal: number,
  isSymLocal: number,
  symIdLocal: number,
  fkeyLocal: number,
): NeutralInstr[] {
  const { anyStrTypeIdx, nativeStrTypeIdx, symbolTypeIdx, symbolKeysEnabled, strFlattenIdx } = resources;
  return [
    { op: "local.get", index: keyParamIdx },
    { op: "value.to_object" },
    { op: "local.set", index: searchAnyLocal },
    ...(symbolKeysEnabled
      ? ([
          { op: "local.get", index: searchAnyLocal },
          { op: "object.is", type: symbolTypeIdx },
          { op: "local.tee", index: isSymLocal },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [
              { op: "local.get", index: searchAnyLocal },
              { op: "object.as", type: symbolTypeIdx },
              { op: "record.get", type: symbolTypeIdx, field: 0 },
              { op: "local.set", index: symIdLocal },
              { op: "object.null", type: nativeStrTypeIdx },
              { op: "local.set", index: fkeyLocal },
            ],
            else: [
              { op: "local.get", index: searchAnyLocal },
              { op: "object.as", type: anyStrTypeIdx },
              { op: "call", funcIdx: strFlattenIdx },
              { op: "local.set", index: fkeyLocal },
            ],
          },
        ] satisfies NeutralInstr[])
      : ([
          { op: "i32.const", value: 0 },
          { op: "local.set", index: isSymLocal },
          { op: "local.get", index: searchAnyLocal },
          { op: "object.as", type: anyStrTypeIdx },
          { op: "call", funcIdx: strFlattenIdx },
          { op: "local.set", index: fkeyLocal },
        ] satisfies NeutralInstr[])),
  ];
}

export function buildObjectKeyMatch(
  resources: ObjectKeyResources & { readonly propEntryTypeIdx: TypeHandle; readonly keyEqualsIdx: FuncHandle },
  entryLocal: number,
  isSymLocal: number,
  symIdLocal: number,
  fkeyLocal: number,
): NeutralInstr[] {
  const { anyStrTypeIdx, symbolKeysEnabled, strFlattenIdx, strEqualsIdx, propEntryTypeIdx, keyEqualsIdx } = resources;
  return symbolKeysEnabled
    ? [
        { op: "local.get", index: entryLocal },
        { op: "object.non_null" },
        { op: "record.get", type: propEntryTypeIdx, field: 0 },
        { op: "local.get", index: isSymLocal },
        { op: "local.get", index: symIdLocal },
        { op: "local.get", index: fkeyLocal },
        { op: "call", funcIdx: keyEqualsIdx },
      ]
    : [
        { op: "local.get", index: entryLocal },
        { op: "object.non_null" },
        { op: "record.get", type: propEntryTypeIdx, field: 0 },
        { op: "object.as", type: anyStrTypeIdx },
        { op: "call", funcIdx: strFlattenIdx },
        { op: "local.get", index: fkeyLocal },
        { op: "object.non_null" },
        { op: "call", funcIdx: strEqualsIdx },
      ];
}

/** Test exact key identity on a non-null entry and an already converted canonical key. */
export function buildExactObjectKeyMatch(entryType: TypeHandle, entry: number, key: number): NeutralInstr[] {
  return [
    { op: "local.get", index: entry },
    { op: "object.non_null" },
    { op: "record.get", type: entryType, field: PROP_ENTRY_FIELD.key },
    { op: "local.get", index: key },
    { op: "object.as", type: COMPARABLE_OBJECT },
    { op: "object.same" },
  ];
}

/** The first bucket an ordinary-table probe visits for the key on the stack. */
export function startObjectPropertyProbe(hash: FuncHandle, mask: number, slot: number): NeutralInstr[] {
  return [
    { op: "call", funcIdx: hash },
    { op: "local.get", index: mask },
    { op: "i32.and" },
    { op: "local.set", index: slot },
  ];
}

/** All ordinary-table probes resolve collisions in the same wrapped order. */
export function advanceObjectPropertyProbe(slot: number, mask: number | NeutralInstr): NeutralInstr[] {
  return [
    { op: "local.get", index: slot },
    { op: "i32.const", value: 1 },
    { op: "i32.add" },
    typeof mask === "number" ? { op: "local.get", index: mask } : mask,
    { op: "i32.and" },
    { op: "local.set", index: slot },
  ];
}

/** Growth and lazy materialization both insert unique live keys into a fresh table. */
export function findVacantPropertySlot(
  tableType: TypeHandle,
  table: number,
  slot: number,
  mask: number | NeutralInstr,
): NeutralInstr[] {
  return whileLoopInstrs([
    { op: "local.get", index: table },
    { op: "local.get", index: slot },
    { op: "sequence.get", type: tableType },
    { op: "object.is_null" },
    { op: "br_if", depth: 1 },
    ...advanceObjectPropertyProbe(slot, mask),
  ]);
}

/** Where a search by identity finds its table, and what it uses. */
export interface IdentitySearch {
  readonly map: number;
  readonly slot: number;
  readonly mask: number;
  readonly entry: number;
  readonly entryType: TypeHandle;
  readonly mapType: TypeHandle;
}

/**
 * Goes through the entries from `slot` on up to a free slot. Runs `hit`, which returns or leaves (depth 3 is the block
 * around the search), with the entry that holds the very key that `key` pushes, and `other` with each one before it.
 */
export function searchByIdentity(
  { map, slot, mask, entry, entryType, mapType }: IdentitySearch,
  key: readonly NeutralInstr[],
  hit: readonly NeutralInstr[],
  other: readonly NeutralInstr[] = [],
): NeutralInstr {
  return blockLoop<NeutralInstr>([
    { op: "local.get", index: map },
    { op: "local.get", index: slot },
    { op: "sequence.get", type: mapType },
    { op: "local.tee", index: entry },
    { op: "object.is_null" },
    { op: "br_if", depth: 1 },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        { op: "local.get", index: entry },
        { op: "record.get", type: entryType, field: PROP_ENTRY_FIELD.key },
        ...key,
        { op: "object.same" },
        { op: "i32.eqz" },
        { op: "br_if", depth: 0 },
        ...hit,
      ],
    },
    ...other,
    ...advanceObjectPropertyProbe(slot, mask),
    { op: "br", depth: 0 },
  ]);
}

/** Mask the index hinted by a hashed key for the receiver's current table. */
export function buildObjectHintedIndex(
  hashedStringType: TypeHandle,
  key: number,
  mask: readonly NeutralInstr[],
): NeutralInstr[] {
  return [
    { op: "local.get", index: key },
    { op: "object.as", type: hashedStringType },
    { op: "record.get", type: hashedStringType, field: HASHED_STRING_SLOT_HINT_FIELD },
    ...mask,
    { op: "i32.and" },
  ];
}

/** Own-table lookup only; a tombstone does not terminate collision probing. */
export function buildObjectFindBody(resources: ObjectFindResources): NeutralInstr[] {
  const { objectTypeIdx, propMapTypeIdx, propEntryTypeIdx, objHashIdx, tombstoneFlag, slotHintStringTypeIdx, arrays } =
    resources;
  const absent: NeutralInstr[] = [{ op: "object.null", type: propEntryTypeIdx }, { op: "return" }];
  const classify = buildObjectKeyClassification(resources, 1, 8, 9, 10, 7);
  const match = buildObjectKeyMatch(resources, 6, 9, 10, 7);
  const identity = slotHintStringTypeIdx !== undefined;
  const liveEntry = (): NeutralInstr[] => [
    { op: "local.get", index: 6 },
    { op: "object.non_null" },
    { op: "record.get", type: propEntryTypeIdx, field: 2 },
    { op: "i32.const", value: tombstoneFlag },
    { op: "i32.and" },
    { op: "i32.eqz" },
  ];
  const exactKey = (): NeutralInstr[] => buildExactObjectKeyMatch(propEntryTypeIdx, 6, 8);
  const hint = slotHintStringTypeIdx ?? -1;
  const withHint = (then: NeutralInstr[]): NeutralInstr[] =>
    hint >= 0
      ? [
          { op: "local.get", index: 8 },
          { op: "object.is", type: hint },
          { op: "if", blockType: { kind: "empty" }, then },
        ]
      : [];
  const hintRef = (): NeutralInstr[] => [
    { op: "local.get", index: 8 },
    { op: "object.as", type: hint },
  ];
  const readEntry = (): NeutralInstr[] => [
    { op: "local.get", index: 2 },
    { op: "local.get", index: 5 },
    { op: "sequence.get", type: propMapTypeIdx },
    { op: "local.tee", index: 6 },
  ];
  const hashKey: NeutralInstr[] = [
    { op: "local.get", index: 1 },
    { op: "call", funcIdx: objHashIdx },
  ];
  const [queryHash, occupiedKey, occupiedHash] = [3, 11, 12];
  const compareByValue: NeutralInstr[] = [
    { op: "local.get", index: 9 },
    { op: "i32.const", value: -1 },
    { op: "i32.eq" },
    { op: "if", blockType: { kind: "empty" }, then: classify },
    ...match,
  ];
  const rejectByHash: NeutralInstr[] = [
    { op: "local.get", index: occupiedKey },
    { op: "object.is", type: hint },
    {
      op: "if",
      blockType: { kind: "val", type: { kind: "i32" } },
      then: [
        { op: "local.get", index: occupiedKey },
        { op: "object.as", type: hint },
        { op: "record.get", type: hint, field: HASHED_STRING_HASH_FIELD },
        { op: "local.tee", index: occupiedHash },
        { op: "i32.const", value: 0 },
        { op: "i32.ne" },
        { op: "local.get", index: occupiedHash },
        { op: "local.get", index: queryHash },
        { op: "i32.xor" },
        { op: "i32.const", value: 0x7fffffff },
        { op: "i32.and" },
        { op: "i32.const", value: 0 },
        { op: "i32.ne" },
        { op: "i32.and" },
      ],
      else: [{ op: "i32.const", value: 0 }],
    },
  ];
  const keyMatches: NeutralInstr[] = identity
    ? [
        { op: "local.get", index: 6 },
        { op: "object.non_null" },
        { op: "record.get", type: propEntryTypeIdx, field: PROP_ENTRY_FIELD.key },
        { op: "local.tee", index: occupiedKey },
        { op: "local.get", index: 8 },
        { op: "object.as", type: COMPARABLE_OBJECT },
        { op: "object.same" },
        {
          op: "if",
          blockType: { kind: "val", type: { kind: "i32" } },
          then: [{ op: "i32.const", value: 1 }],
          else: [
            // Different cached content hashes rule out equality before
            // classification or flattening. A collision still compares values.
            ...rejectByHash,
            {
              op: "if",
              blockType: { kind: "val", type: { kind: "i32" } },
              then: [{ op: "i32.const", value: 0 }],
              else: [
                { op: "local.get", index: occupiedKey },
                { op: "object.is", type: resources.anyStrTypeIdx },
                { op: "local.get", index: 8 },
                { op: "object.is", type: resources.anyStrTypeIdx },
                { op: "i32.and" },
                {
                  op: "if",
                  blockType: { kind: "val", type: { kind: "i32" } },
                  then: [
                    { op: "local.get", index: occupiedKey },
                    { op: "object.as", type: resources.anyStrTypeIdx },
                    { op: "local.get", index: 8 },
                    { op: "object.as", type: resources.anyStrTypeIdx },
                    { op: "call", funcIdx: resources.strEqualsIdx },
                  ],
                  else: compareByValue,
                },
              ],
            },
          ],
        },
      ]
    : match;
  return [
    // (#2866) classify the search key → searchAny(8)/isSym(9)/symId(10)/fkey(7).
    // For canonical keys, -1 defers that work until a probe needs value equality.
    ...(identity
      ? ([
          { op: "i32.const", value: -1 },
          { op: "local.set", index: 9 },
          { op: "local.get", index: 1 },
          { op: "value.to_object" },
          { op: "local.set", index: 8 },
        ] satisfies NeutralInstr[])
      : classify),
    // arr = o.props ; cap = arr.len ; mask = cap - 1
    { op: "local.get", index: 0 },
    { op: "record.get", type: objectTypeIdx, field: 1 },
    { op: "local.tee", index: 2 },
    { op: "sequence.length" },
    ...(identity ? [] : ([{ op: "local.tee", index: 3 }] satisfies NeutralInstr[])),
    { op: "i32.const", value: 1 },
    { op: "i32.sub" },
    { op: "local.set", index: 4 },
    // The slot hint holds no references. Mask it for the receiver's current table, then verify the live key.
    ...withHint([
      ...buildObjectHintedIndex(hint, 8, [{ op: "local.get", index: 4 }]),
      { op: "local.set", index: 5 },
      ...readEntry(),
      { op: "object.is_null" },
      { op: "i32.eqz" },
      {
        op: "if",
        blockType: { kind: "empty" },
        then: [
          ...exactKey(),
          ...liveEntry(),
          { op: "i32.and" },
          {
            op: "if",
            blockType: { kind: "empty" },
            then: [{ op: "local.get", index: 6 }, { op: "return" }],
          },
        ],
      },
      // After a hint miss, reuse the index local for the cached hash. It is
      // still zero for other key types, which take the canonical hash path.
      ...hintRef(),
      { op: "record.get", type: hint, field: HASHED_STRING_HASH_FIELD },
      { op: "local.set", index: 5 },
    ]),
    // The table mask removes the cache's high validity bit as well.
    ...(identity
      ? ([
          { op: "local.get", index: 5 },
          {
            op: "if",
            blockType: { kind: "val", type: { kind: "i32" } },
            then: [{ op: "local.get", index: 5 }],
            else: hashKey,
          },
        ] satisfies NeutralInstr[])
      : hashKey),
    ...(identity ? ([{ op: "local.tee", index: queryHash }] satisfies NeutralInstr[]) : []),
    { op: "local.get", index: 4 },
    { op: "i32.and" },
    { op: "local.set", index: 5 },
    {
      op: "block",
      blockType: { kind: "empty" },
      body: [
        {
          op: "loop",
          blockType: { kind: "empty" },
          body: [
            // e = arr[i]
            ...readEntry(),
            // if e == null → key absent → return null
            { op: "object.is_null" },
            {
              op: "if",
              blockType: { kind: "empty" },
              then: arrays
                ? [
                    { op: "local.get", index: 0 },
                    { op: "object.is", type: arrays.typeIdx },
                    {
                      op: "if",
                      blockType: { kind: "empty" },
                      then: [
                        { op: "local.get", index: 0 },
                        { op: "local.get", index: 1 },
                        { op: "call", funcIdx: arrays.find },
                        { op: "return" },
                      ],
                    },
                    ...absent,
                  ]
                : absent,
            },
            // if !(e.flags & TOMBSTONE) && key_match(e.key) → return e  (#2866)
            ...liveEntry(),
            {
              op: "if",
              blockType: { kind: "empty" },
              then: [
                ...keyMatches,
                {
                  op: "if",
                  blockType: { kind: "empty" },
                  then: [
                    ...withHint([
                      ...hintRef(),
                      { op: "local.get", index: 5 },
                      { op: "record.set", type: hint, field: HASHED_STRING_SLOT_HINT_FIELD },
                    ]),
                    { op: "local.get", index: 6 },
                    { op: "return" },
                  ],
                },
              ],
            },
            // i = (i + 1) & mask ; loop
            ...advanceObjectPropertyProbe(5, 4),
            { op: "br", depth: 0 },
          ],
        },
      ],
    },
    { op: "object.null", type: propEntryTypeIdx },
  ];
}

/** Caller supplies a fresh hint sequence at the original late registration point. */
export function buildObjectPropertyKeyLateArm(resources: {
  readonly externToStringIdx: FuncHandle;
  readonly toPrimitiveIdx: FuncHandle;
  readonly symbolKeysEnabled: boolean;
  readonly symbolTypeIdx: TypeHandle;
  readonly stringHintInstrs: readonly NeutralInstr[];
}): NeutralInstr[] {
  const { externToStringIdx, toPrimitiveIdx, symbolKeysEnabled, symbolTypeIdx, stringHintInstrs } = resources;
  const toStringArm: NeutralInstr[] = [
    { op: "local.get", index: 0 },
    { op: "call", funcIdx: externToStringIdx },
    { op: "return" },
  ];
  const nonSymbolToStringArm: NeutralInstr[] = [
    // primitive = ToPrimitive(key, "string"); reuse parameter 0 so this
    // splice needs no additional local in the already-expanded helper.
    { op: "local.get", index: 0 },
    ...stringHintInstrs,
    { op: "call", funcIdx: toPrimitiveIdx },
    { op: "local.set", index: 0 },
    ...(symbolKeysEnabled
      ? ([
          // ToPropertyKey preserves a Symbol primitive instead of
          // applying ToString to it.
          { op: "local.get", index: 0 },
          { op: "value.to_object" },
          { op: "object.is", type: symbolTypeIdx },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "local.get", index: 0 }, { op: "return" }] },
        ] satisfies NeutralInstr[])
      : []),
    ...toStringArm,
  ];
  return nonSymbolToStringArm;
}
