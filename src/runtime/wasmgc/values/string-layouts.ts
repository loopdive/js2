// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import type { TypeDef } from "../../../wasm/model/module-records.js";
import type { FieldDef, ArrayTypeDef } from "../../../wasm/model/module-records.js";
import type { ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { RecordRole } from "../../../wasm/model/record-roles.js";

type StringScalar = Exclude<ValType, { kind: "ref" | "ref_null" }>;
interface StringStructShape<R, P> {
  kind: "struct";
  name: string;
  role?: RecordRole;
  fields: (Omit<FieldDef, "type"> & { type: StringScalar | R })[];
  parent: P;
}
function numericStringShape(shape: StringStructShape<Extract<ValType, { kind: "ref" }>, number>): TypeDef {
  const { parent, ...descriptor } = shape;
  return { ...descriptor, superTypeIdx: parent };
}

export interface NativeStringLayout {
  readonly nativeStrDataTypeIdx: number;
  readonly anyStrTypeIdx: number;
  readonly nativeStrTypeIdx: number;
  readonly consStrTypeIdx: number;
  readonly hashedStrTypeIdx: number;
  readonly utf8StrDataTypeIdx: number;
  readonly utf8StrTypeIdx: number;
}

export function createErrorStructType(): TypeDef {
  return {
    kind: "struct",
    name: "$Error_struct",
    fields: [
      { name: "tag", type: { kind: "i32" }, mutable: false },
      { name: "message", type: { kind: "externref" }, mutable: true },
      // (#4485) Mutable since the §20.5.3.4 own-`name` slice: `err.name = "X"`
      // is an ordinary writable own-property write (`Error.prototype.name` is
      // `{writable:true}`), and the standalone `.name` READ is a hard
      // `struct.get` of this field, so a write that landed anywhere else was
      // simply invisible — `e.name = ""; e.name` read back `"Error"`. Same
      // rationale as `stack` below; the field index is unchanged, so no other
      // reader moves.
      { name: "name", type: { kind: "externref" }, mutable: true },
      // (#1536) $stack — fieldIdx 3, kept AFTER message(1)/name(2) so their
      // indices stay stable. `error.stack` is non-standard (no normative
      // test262 coverage); materializing a real stack trace needs no Wasm
      // primitive, so standalone constructs it as `ref.null.extern` (reads
      // back as `undefined`, not a trap). Mutable so a future `err.stack = …`
      // write can land here without a struct-type change.
      { name: "stack", type: { kind: "externref" }, mutable: true },
      // (#2188) $userClassId — fieldIdx 4. Per-user-Error-subclass brand that
      // distinguishes sibling `extends Error` classes which all share the SAME
      // builtin parent `$tag` (field 0). `__new_<Parent>` writes the sentinel
      // `-1` (a plain builtin Error / the shared parent ctor has no user-class
      // brand); the subclass `super()` site overwrites it with the subclass's
      // `classTagMap` id (see emitSetSubclassUserBrand in class-bodies.ts). The
      // standalone `instanceof <UserSubclass>` path reads this field instead of
      // the shared builtin tag, so `(new A) instanceof B` is false for distinct
      // siblings A,B. Mutable: the brand is written AFTER struct.new at the
      // per-subclass construction site, not baked into the shared parent ctor.
      // Kept LAST so fields 0..3 stay stable.
      { name: "userClassId", type: { kind: "i32" }, mutable: true },
      // (#2101a R5) $props — fieldIdx 5. Backing store for user-declared OWN
      // fields on an externref-backed Error subclass (`class A extends Error {
      // code = 0 }`). Such an instance IS this `$Error_struct` (no per-subclass
      // WasmGC struct), so own fields have nowhere to live — `this.code = …`
      // previously cast `this` to the vestigial `$A` struct and trapped. Holds
      // an externref to an open `$Object` (the LANDED object-runtime), lazily
      // allocated via `__new_plain_object()` on the first own-field write;
      // reads/writes route through `__extern_get`/`__extern_set`. `ref.null`
      // until first written. Stored as externref (not `ref null $Object`) to
      // avoid a forward type-reference to `$Object` here — `$Object` is
      // registered lazily by the object-runtime, which may run AFTER this
      // struct. Kept LAST so fields 0..4 stay stable.
      { name: "props", type: { kind: "externref" }, mutable: true },
    ],
  };
}

export function createStringDataType(): ArrayTypeDef {
  return {
    kind: "array",
    name: "__str_data",
    role: "string-data",
    element: { kind: "i16" },
    mutable: true,
  };
}

export function createAnyStringType(): TypeDef {
  return numericStringShape(createAnyStringShape(-1));
}
export function createAnyStringShape<P>(parent: P): StringStructShape<never, P> {
  return {
    kind: "struct",
    name: "AnyString",
    role: "string",
    fields: [{ name: "len", type: { kind: "i32" }, mutable: false }],
    parent,
  };
}

export function createNativeStringType(layout: NativeStringLayout): TypeDef {
  return numericStringShape(
    createNativeStringShape({ kind: "ref", typeIdx: layout.nativeStrDataTypeIdx }, layout.anyStrTypeIdx),
  );
}

export function createNativeStringShape<R, P>(data: R, parent: P): StringStructShape<R, P> {
  return {
    kind: "struct",
    name: "NativeString",
    role: "flat-string",
    fields: [
      { name: "len", type: { kind: "i32" }, mutable: false },
      { name: "off", type: { kind: "i32" }, mutable: false },
      { name: "data", type: data, mutable: false },
    ],
    parent,
  };
}

/** `$NativeString` field indices, in `createNativeStringShape`'s order. */
export const NATIVE_STR_FIELD_LEN = 0;
export const NATIVE_STR_FIELD_OFF = 1;
export const NATIVE_STR_FIELD_DATA = 2;

/** Field `field` of the flat string (type `flatType`) in local `local`, pushed. */
export function flatStringField(local: number, flatType: number, field: number): NeutralInstr[] {
  return [
    { op: "local.get", index: local },
    { op: "record.get", type: flatType, field },
  ];
}

/** `[] -> [data, start]`: where the code units of the flat string in `local` begin, as a scan takes them. */
export function flatStringStart(local: number, flatType: number): NeutralInstr[] {
  return [NATIVE_STR_FIELD_DATA, NATIVE_STR_FIELD_OFF].flatMap((field) => flatStringField(local, flatType, field));
}

/** `data = flat.data; start = flat.off; end = flat.off + flat.len`: the code units of the flat string in `flat`. */
export function nativeStringBoundsInstrs(
  nativeStrTypeIdx: number,
  flat: number,
  data: number,
  start: number,
  end: number,
): NeutralInstr[] {
  const field = (index: number) => flatStringField(flat, nativeStrTypeIdx, index);
  return [
    ...field(NATIVE_STR_FIELD_DATA),
    { op: "local.set", index: data },
    ...field(NATIVE_STR_FIELD_OFF),
    { op: "local.set", index: start },
    ...field(NATIVE_STR_FIELD_LEN),
    { op: "local.get", index: start },
    { op: "i32.add" },
    { op: "local.set", index: end },
  ];
}

export function createConsStringType(layout: NativeStringLayout): TypeDef {
  return numericStringShape(
    createConsStringShape({ kind: "ref", typeIdx: layout.anyStrTypeIdx }, layout.anyStrTypeIdx),
  );
}
export function createConsStringShape<R extends object, P>(anyString: R, parent: P): StringStructShape<R, P> {
  return {
    kind: "struct",
    name: "ConsString",
    role: "string-rope",
    fields: [
      { name: "len", type: { kind: "i32" }, mutable: false },
      // (#3673) left/right are mutable so `__str_flatten` can memoize: after
      // flattening a rope it rewrites the cons in place to (left=flat result,
      // right=""), turning every later flatten of the same rope into a two-
      // field fast path instead of an O(len) re-copy. `len` stays immutable —
      // the rewrite preserves the total length.
      { name: "left", type: { ...anyString }, mutable: true },
      { name: "right", type: { ...anyString }, mutable: true },
    ],
    parent,
  };
}

/** `$ConsString` field indices after the length, in `createConsStringShape`'s order. */
export const CONS_STR_FIELD_LEFT = 1;
export const CONS_STR_FIELD_RIGHT = 2;

/** How many code units of a tail are text. Its length is its room. */
export const TAIL_STRING_USED_FIELD = 3;

/**
 * The growing right part of ropes, never a string of its own: a program reaches it only through a rope, which takes as
 * many code units of it as its length leaves after its left part.
 */
export function createTailStringShape<R, P>(data: R, parent: P): StringStructShape<R, P> {
  const flat = createNativeStringShape(data, parent);
  return {
    kind: "struct",
    name: "TailString",
    fields: [...flat.fields, { name: "used", type: { kind: "i32" }, mutable: true }],
    parent,
  };
}

/** Zero until computed, then the low 31 hash bits with the high bit set. */
export const HASHED_STRING_HASH_FIELD = 3;

/** Prepared Standalone uses `cacheGen` as the checked own-property table slot hint. */
export const HASHED_STRING_SLOT_HINT_FIELD = 4;

/** Prepared Standalone keeps the pieces of a split (entry) by a separator (owner) here, see string-split-memo.ts. */
export const HASHED_STRING_CACHE_OWNER_FIELD = 5;
export const HASHED_STRING_CACHE_ENTRY_FIELD = 6;

export function createHashedStringType(layout: NativeStringLayout): TypeDef {
  return numericStringShape(
    createHashedStringShape({ kind: "ref", typeIdx: layout.nativeStrDataTypeIdx }, layout.nativeStrTypeIdx),
  );
}
export function createHashedStringShape<R, P>(data: R, parent: P): StringStructShape<R, P> {
  return {
    kind: "struct",
    name: "HashedString",
    fields: [
      { name: "len", type: { kind: "i32" }, mutable: false },
      { name: "off", type: { kind: "i32" }, mutable: false },
      { name: "data", type: data, mutable: false },
      { name: "hash", type: { kind: "i32" }, mutable: true },
      // Prepared standalone uses this word only as a checked property-table slot hint.
      { name: "cacheGen", type: { kind: "i32" }, mutable: true },
      { name: "cacheOwner", type: { kind: "anyref" }, mutable: true },
      { name: "cacheEntry", type: { kind: "anyref" }, mutable: true },
      // (#3673 round 21) the owner's props ARRAY at population time — a grow
      // replaces the array, so `ref.eq` on it is a per-object staleness check
      // (replaces the global `__obj_table_gen`, whose bump on ANY object's
      // grow cold-started every cache twice per parse via acorn's options
      // build). Field 4 degrades to a populated flag (0/1).
      { name: "cacheProps", type: { kind: "anyref" }, mutable: true },
    ],
    parent,
  };
}

/**
 * A short text whose data has room behind it, which texts that go on from it share. The last code unit of the data says
 * how many are used (`string-concat-bodies.ts`). To every reader it is a hashed string like any other.
 */
export function createRoomyStringShape<R, P>(data: R, hashed: P): StringStructShape<R, P> {
  return { ...createHashedStringShape(data, hashed), name: "RoomyString" };
}

export function createUtf8StringDataType(): ArrayTypeDef {
  return {
    kind: "array",
    name: "__str_data_u8",
    element: { kind: "i8" },
    mutable: true,
  };
}

export function createUtf8StringType(layout: NativeStringLayout): TypeDef {
  return numericStringShape(
    createUtf8StringShape({ kind: "ref", typeIdx: layout.utf8StrDataTypeIdx }, layout.anyStrTypeIdx),
  );
}
export function createUtf8StringShape<R, P>(data: R, parent: P): StringStructShape<R, P> {
  return {
    kind: "struct",
    name: "Utf8String",
    fields: [
      // JS-visible code-unit (UTF-16) length — preserves observable
      // `.length` / indexing / comparison semantics (issue Non-goals).
      { name: "len", type: { kind: "i32" }, mutable: false },
      // Canonical-ABI byte length (>= len for multi-byte scalars; == len for ascii).
      { name: "byteLen", type: { kind: "i32" }, mutable: false },
      { name: "off", type: { kind: "i32" }, mutable: false },
      { name: "data", type: data, mutable: false },
    ],
    parent,
  };
}
