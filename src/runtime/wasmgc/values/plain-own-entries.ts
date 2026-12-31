// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9968) The entries of a plain object, read off its table: what the quick answers of for-in (`plain-for-in-keys.ts`),
 * `Object.keys`, `Object.values` and `Object.entries` (`plain-own-lists.ts`), a copy (`plain-own-copy.ts`) and
 * `Object.assign` (`plain-own-assign.ts`) share. An entry holds the number it was created by. Names have the order of
 * these numbers, which have gaps where a property was deleted.
 */
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { ArgumentVectorTypes } from "./argument-vector-bodies.js";
import { BUILTIN_REALM_INITIALIZED } from "./builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "./builtin-function-prototype-bodies.js";
import {
  globalGet,
  i32Const as n,
  i32Local,
  i32If,
  ifEmpty,
  localGet as get,
  localSet as set,
  localTee as tee,
  nullableRef,
  objectAs,
  objectIs,
  recordGet,
} from "./emit-idioms.js";
import { guardOrdinaryObject } from "./fresh-ordinary-record-body.js";
import type { GlobalObjectOperands } from "./global-key-bodies.js";
import { OBJECT_FIELD, PROP_ENTRY_FIELD } from "./object-layouts.js";
import {
  asOrdinaryObject,
  ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags,
  PLAIN_MARKS,
  testBrand,
} from "./ordinary-object-descriptor-common.js";
import { scanLivePropertyEntries } from "./ordinary-object-storage-bodies.js";

export type PlainObjectOperands = BuiltinFunctionPrototypeOperands &
  ArgumentVectorTypes & { readonly globalObject?: GlobalObjectOperands };

/** The locals of a scan over the entries of an object. */
export type EntryScanLocals = Readonly<Record<"map" | "entry" | "cursor" | "capacity", number>>;

type ScanTypes = Pick<PlainObjectOperands, "objectTypeIdx" | "entryTypeIdx" | "mapTypeIdx">;
type SymbolTypes = EntryType & Pick<PlainObjectOperands, "propertySymbolType">;
export type SymbolScanOperands = Admission & ScanTypes & SymbolTypes;

/** The object of a scan and the locals of {@link EntryScanLocals}. */
export const scanSlots = (d: ScanTypes) => ({
  owner: { name: "owner", type: nullableRef(d.objectTypeIdx) },
  map: { name: "map", type: nullableRef(d.mapTypeIdx) },
  entry: { name: "entry", type: nullableRef(d.entryTypeIdx) },
  cursor: i32Local("cursor"),
  capacity: i32Local("capacity"),
});

/** How many blocks lie around the body of a scan: its two tests, its loop and its block. */
export const SCAN_DEPTH = 4;

export const entryValue = (d: PlainObjectOperands, at: EntryScanLocals, index: number): NeutralInstr[] => [
  ...entryField(d, at, index),
  { op: "value.from_object" },
];
type ObjectType = Pick<PlainObjectOperands, "objectTypeIdx">;
export const objectField = (d: ObjectType, object: number, index: number): NeutralInstr[] => [
  get(object),
  recordGet(d.objectTypeIdx, index),
];
type EntryType = Pick<PlainObjectOperands, "entryTypeIdx">;
type EntryLocal = Pick<EntryScanLocals, "entry">;
export const entryField = (d: EntryType, { entry }: EntryLocal, index: number): NeutralInstr[] => [
  get(entry),
  recordGet(d.entryTypeIdx, index),
];
export const entryFlag = (d: EntryType, at: EntryLocal, flag: number): NeutralInstr[] => [
  ...entryField(d, at, PROP_ENTRY_FIELD.flags),
  n(flag),
  { op: "i32.and" },
];
type Admission = Pick<PlainObjectOperands, "state" | "globalObject" | "objectTypeIdx" | "stringWrapperType">;
export const isObject = (d: Pick<Admission, "objectTypeIdx">, object: number, global: number): NeutralInstr[] => [
  get(object),
  globalGet(global),
  ...asOrdinaryObject(d.objectTypeIdx),
  { op: "object.same" },
];
/** The global object lists names its storage does not hold. */
export const refuseGlobalObject = (d: Admission, object: number, depth: number): NeutralInstr[] =>
  d.globalObject ? [...isObject(d, object, d.globalObject.object), { op: "br_if", depth }] : [];

/** `body`, {@link SCAN_DEPTH} blocks deep, for every entry of `object`. */
export function eachEntry(d: ScanTypes, at: EntryScanLocals, object: number, body: NeutralInstr[]): NeutralInstr[] {
  return [
    ...objectField(d, object, OBJECT_FIELD.props),
    tee(at.map),
    { op: "sequence.length" },
    set(at.capacity),
    ...scanLivePropertyEntries(
      { propMapTypeIdx: d.mapTypeIdx, propEntryTypeIdx: d.entryTypeIdx, tombstoneFlag: flags.tombstone },
      at,
      body,
    ),
  ];
}

/** Parameter `index`, passed as a JavaScript value, as an object. */
export const passedObject = (index: number): NeutralInstr[] => [get(index), { op: "value.to_object" }];

/**
 * Leaves the block around it unless `object` pushes a plain object with no other mark than `allowed`; it goes to
 * `owner`.
 */
export const admitPlainObject = (
  d: Admission,
  owner: number,
  object: readonly NeutralInstr[] = passedObject(0),
  allowed: number = PLAIN_MARKS,
): NeutralInstr[] => {
  const leave: NeutralInstr = { op: "br_if", depth: 0 };
  return [
    globalGet(d.state),
    n(BUILTIN_REALM_INITIALIZED),
    { op: "i32.ne" },
    leave,
    ...object,
    objectIs(d.objectTypeIdx),
    { op: "i32.eqz" },
    leave,
    ...object,
    objectAs(d.objectTypeIdx),
    set(owner),
    ...guardOrdinaryObject(
      { objectType: d.objectTypeIdx, stringWrapperType: d.stringWrapperType },
      owner,
      leave,
      allowed,
    ),
    ...refuseGlobalObject(d, owner, 0),
  ];
};

/**
 * In a scan: leaves the block around it for a property that is not enumerable, has a flag of `refused` or is a module's
 * binding. That one may have no value yet, and then even a question for its attributes throws.
 */
export const refuseUnlessEnumerable = (d: EntryType, at: EntryLocal, depth: number, refused = 0): NeutralInstr[] => [
  ...entryFlag(d, at, flags.enumerable | flags.moduleBinding | refused),
  n(flags.enumerable),
  { op: "i32.ne" },
  { op: "br_if", depth },
];

/** In a scan: leaves the block around it for a property that is no enumerable data property. */
export const refuseUnlessData = (d: PlainObjectOperands, at: EntryScanLocals, depth: number): NeutralInstr[] =>
  refuseUnlessEnumerable(d, at, depth, flags.accessor);

export const refuseSymbol = (d: SymbolTypes, at: EntryLocal, depth: number): NeutralInstr[] => [
  ...entryField(d, at, PROP_ENTRY_FIELD.key),
  objectIs(d.propertySymbolType),
  { op: "br_if", depth },
];

/** Array indices precede names. A list that ignores symbols can skip just the current entry for them. */
export const refuseUnlessName = (
  d: PlainObjectOperands,
  at: EntryScanLocals,
  depth: number,
  symbolDepth = depth,
): NeutralInstr[] => [
  ...refuseSymbol(d, at, symbolDepth),
  ...entryValue(d, at, PROP_ENTRY_FIELD.key),
  { op: "call", funcIdx: d.arrayIndex },
  { op: "i64.const", value: 0n },
  { op: "i64.ge_s" },
  { op: "br_if", depth },
];

/**
 * An array cannot lose its length property. With one entry it has no other own name in
 * the table. For a computed name, rule out separately stored elements inside the
 * array arm before testing the count. Symbol and non-index callers need no guard.
 */
export function hasOnlyArrayLength(
  d: ObjectType,
  owner: number,
  excludeIndex: readonly NeutralInstr[] = [],
): NeutralInstr[] {
  return [
    ...testBrand(objectField(d, owner, OBJECT_FIELD.flags), REALM_BRAND.array),
    i32If([...excludeIndex, ...objectField(d, owner, OBJECT_FIELD.count), n(1), { op: "i32.eq" }], [n(0)]),
  ];
}
