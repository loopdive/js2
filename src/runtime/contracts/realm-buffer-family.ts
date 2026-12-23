// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) §25.1 and §25.3, (#7978) §23.2: the names, element types and contracts of the realm's buffer family, which
 * the catalog (`native-realm-catalog.ts`), the IR and the backend share. Semantic data only.
 */

import type { RealmMethod } from "../../shared/contracts/realm-method.js";

/** The buffers, `ArrayBuffer` and `DataView`. */
export const BUFFER_CONSTRUCTORS = Object.freeze(["ArrayBuffer", "DataView"] as const);
export type BufferConstructor = (typeof BUFFER_CONSTRUCTORS)[number];
/**
 * (#8365) §25.2: the shared buffers, on the buffers' carrier with a brand of their own. A family beside the buffers, so
 * only a program that names it holds it.
 */
export const SHARED_BUFFER_CONSTRUCTORS = Object.freeze(["SharedArrayBuffer"] as const);
export type SharedBufferConstructor = (typeof SHARED_BUFFER_CONSTRUCTORS)[number];
/** The contract that creates each constructor's objects. */
export const BUFFER_CREATION = Object.freeze({
  ArrayBuffer: "js.object.create-array-buffer",
  DataView: "js.object.create-data-view",
} as const);
export const SHARED_BUFFER_CREATION = Object.freeze({
  SharedArrayBuffer: "js.object.create-shared-array-buffer",
} as const);
/** A realm holds the buffers whole: where it holds this prototype, it holds both constructors' rows. */
export const ARRAY_BUFFER_PROTOTYPE_ID = "%ArrayBuffer.prototype%";
export const SHARED_ARRAY_BUFFER_PROTOTYPE_ID = "%SharedArrayBuffer.prototype%";
/** (#8168) ArrayBuffer's static (§25.1.5.1): whether its argument has a [[ViewedArrayBuffer]]. */
export const ARRAY_BUFFER_IS_VIEW = "isView";

/**
 * Each element type's size in bytes (§23.2, Table 70): a TypedArray's `BYTES_PER_ELEMENT`, and the bytes a DataView
 * accessor and an element read and write. `Uint8Clamped` and (#8653) the BigInt types are a TypedArray's only, and
 * (#8419) `Float16` a DataView's only (`UNHELD_TYPED_ARRAY_CONSTRUCTORS`). The selector the realm's bodies read is a
 * type's position in the list of its kind of view.
 */
export const ELEMENT_SIZE = Object.freeze({
  Int8: 1,
  Uint8: 1,
  Int16: 2,
  Uint16: 2,
  Int32: 4,
  Uint32: 4,
  Float32: 4,
  Float64: 8,
  Uint8Clamped: 1,
  Float16: 2,
  BigInt64: 8,
  BigUint64: 8,
} as const);
/** (#8653) The TypedArray element types of [[ContentType]] BigInt (ES2020). */
export const BIGINT_ARRAY_ELEMENTS = Object.freeze(["BigInt64", "BigUint64"] as const);
export type BigIntArrayElement = (typeof BIGINT_ARRAY_ELEMENTS)[number];
/** The element types of Numbers. */
export type ViewElement = Exclude<keyof typeof ELEMENT_SIZE, BigIntArrayElement>;
const numberElementsBut = <T extends ViewElement>(other: T) =>
  Object.freeze(
    (Object.keys(ELEMENT_SIZE) as (keyof typeof ELEMENT_SIZE)[]).filter(
      (element): element is Exclude<ViewElement, T> =>
        element !== other && !BIGINT_ARRAY_ELEMENTS.some((bigint) => bigint === element),
    ),
  );
export const TYPED_ARRAY_ELEMENTS = numberElementsBut("Float16");
export type TypedArrayElement = (typeof TYPED_ARRAY_ELEMENTS)[number];
/**
 * The element types of a realm's TypedArrays, by position the selector its bodies and the IR read: (#8653) the BigInt
 * types last, where it holds them, so a selector past the Number types is a BigInt type's.
 */
export const realmArrayElements = (bigints: boolean): readonly (TypedArrayElement | BigIntArrayElement)[] =>
  bigints ? [...TYPED_ARRAY_ELEMENTS, ...BIGINT_ARRAY_ELEMENTS] : TYPED_ARRAY_ELEMENTS;
export const DATA_VIEW_ELEMENTS = numberElementsBut("Uint8Clamped");
export type DataViewElement = (typeof DATA_VIEW_ELEMENTS)[number];

/** A DataView accessor is `get` or `set` of one element type. */
export type DataViewMethod = `${"get" | "set"}${DataViewElement}`;
/** What each accessor does: its element type's selector, and whether it stores. */
export const DATA_VIEW_ACCESSES = Object.freeze(
  Object.fromEntries(
    DATA_VIEW_ELEMENTS.flatMap((element, selector) => [
      [`get${element}`, { selector, stores: false }],
      [`set${element}`, { selector, stores: true }],
    ]),
  ),
) as Readonly<Record<DataViewMethod, { readonly selector: number; readonly stores: boolean }>>;
export const DATA_VIEW_METHODS = Object.freeze(Object.keys(DATA_VIEW_ACCESSES) as DataViewMethod[]);
export const DATA_VIEW_METHOD_ROWS: readonly RealmMethod[] = DATA_VIEW_METHODS.map((name) => [
  name,
  name.startsWith("set") ? 2 : 1,
  ["ToIndex", "ToNumber", "ToBoolean", name.startsWith("set") ? "SetViewValue" : "GetViewValue"],
]);

/** (#8168) §25.1.5.1: ArrayBuffer.isView reads only its argument's internal slots. */
export const ARRAY_BUFFER_STATICS: readonly RealmMethod[] = [[ARRAY_BUFFER_IS_VIEW, 1, []]];

/** The realm contracts the buffers' functions serve. Kept here for the IR and the backend, as the RegExp list is. */
export const BUFFER_CONTRACTS = Object.freeze([
  "js.object.to-index",
  ...Object.values(BUFFER_CREATION),
  "js.object.data-view-length",
  "js.object.data-view-get",
  "js.object.data-view-set",
  "js.object.buffer-slice-length",
  "js.object.buffer-slice-copy",
  "js.object.detach-array-buffer",
] as const);
export type BufferContract = (typeof BUFFER_CONTRACTS)[number];
/** (#8365) The contract only a realm holding the shared buffers serves; the others take either buffer. */
export const SHARED_BUFFER_CONTRACTS = Object.freeze(Object.values(SHARED_BUFFER_CREATION));
export type SharedBufferContract = (typeof SHARED_BUFFER_CONTRACTS)[number];

/**
 * (#8168) The message of the TypeError of an operation on a detached buffer: the realm's bodies throw it, and the
 * legalization's ValidateTypedArray.
 */
export const DETACHED_BUFFER_MESSAGE = "Cannot perform this operation on a detached ArrayBuffer";

/** (#7978) The TypedArray constructors of ES2015, by element type. */
export type TypedArrayConstructor = `${TypedArrayElement}Array`;
export const TYPED_ARRAY_CONSTRUCTORS = Object.freeze(
  TYPED_ARRAY_ELEMENTS.map((element): TypedArrayConstructor => `${element}Array`),
);
/** (#8653) The TypedArray constructors of BigInt elements, a family beside the TypedArrays: only a program that names one holds it. */
export type BigIntArrayConstructor = `${BigIntArrayElement}Array`;
export const BIGINT_ARRAY_CONSTRUCTORS = Object.freeze(
  BIGINT_ARRAY_ELEMENTS.map((element): BigIntArrayConstructor => `${element}Array`),
);
/**
 * The TypedArray constructor of a later edition the realm does not hold (Float16, ES2025): the realm's global object
 * has no such property, so `typeof` of the name is "undefined" (the harness's feature test) and any other read of it
 * is refused by name.
 */
export const UNHELD_TYPED_ARRAY_CONSTRUCTORS: ReadonlySet<string> = new Set(["Float16Array"]);
/** %TypedArray% (§23.2.1), the constructors' [[Prototype]]: no global names it. */
export const TYPED_ARRAY_ID = "%TypedArray%";
/** A realm holds the TypedArrays whole: where it holds this prototype, it holds every TypedArray row. */
export const TYPED_ARRAY_PROTOTYPE_ID = "%TypedArray.prototype%";
/**
 * (#8332) The contracts of a Uint8Array's text forms (`uint8-array-text.ts`): FromBase64 and FromHex (§23.3.4, §23.3.6)
 * as two answers of one decoding, the length of its [[Bytes]] under a maximum length (-1 where its [[Error]] is a
 * SyntaxError) and, writing them into a Uint8Array of that maximum length, its [[Read]]; and the encoding of a
 * Uint8Array's bytes.
 */
export const UINT8_ARRAY_TEXT_CONTRACTS = [
  "js.object.uint8-array-decoded-length",
  "js.object.uint8-array-decode",
  "js.object.uint8-array-encode",
] as const;
/**
 * The realm contracts the TypedArrays' functions serve: construction, a view's window, the write of a converted
 * element, the element index a key names on an object (`typed-array-key`, the integer-indexed exotic object's
 * CanonicalNumericIndexString), a TypedArray's builtinTag, (#8070) its [[ArrayLength]] (`typed-array-count`), the
 * slots a new TypedArray on the same buffer reads ((#8098) its element type, its [[ViewedArrayBuffer]] and the byte
 * offset of an element), (#8168) IsTypedArrayOutOfBounds and (#8332) a Uint8Array's text forms
 * ({@link UINT8_ARRAY_TEXT_CONTRACTS}).
 */
export const TYPED_ARRAY_CONTRACTS = Object.freeze([
  "js.object.create-typed-array",
  "js.object.create-typed-array-view",
  "js.object.typed-array-length",
  "js.object.typed-array-set",
  "js.object.typed-array-key",
  "js.object.typed-array-tag",
  "js.object.typed-array-count",
  "js.object.typed-array-element",
  "js.object.typed-array-buffer",
  "js.object.typed-array-byte-offset",
  "js.object.typed-array-out-of-bounds",
  ...UINT8_ARRAY_TEXT_CONTRACTS,
] as const);
export type TypedArrayContract = (typeof TYPED_ARRAY_CONTRACTS)[number];
/**
 * (#8653) The contract only a realm holding the BigInt arrays serves: the write of an element of either content type,
 * whose value the caller converted by the TypedArray's.
 */
export const BIGINT_ARRAY_CONTRACTS = Object.freeze(["js.object.typed-array-set-converted"] as const);
export type BigIntArrayContract = (typeof BIGINT_ARRAY_CONTRACTS)[number];
export const BUFFER_FAMILY_CONTRACTS = Object.freeze([
  ...BUFFER_CONTRACTS,
  ...TYPED_ARRAY_CONTRACTS,
  ...BIGINT_ARRAY_CONTRACTS,
  ...SHARED_BUFFER_CONTRACTS,
]);
export type BufferFamilyContract = (typeof BUFFER_FAMILY_CONTRACTS)[number];

/**
 * The getter-only accessors the realm answers from the object's internal slots, by the constructor whose prototype
 * holds them: (#7978) every TypedArray inherits %TypedArray.prototype%'s.
 */
export const BUFFER_ACCESSORS = Object.freeze({
  ArrayBuffer: Object.freeze(["byteLength"] as const),
  SharedArrayBuffer: Object.freeze(["byteLength"] as const),
  DataView: Object.freeze(["buffer", "byteLength", "byteOffset"] as const),
  TypedArray: Object.freeze(["buffer", "byteLength", "byteOffset", "length", "Symbol.toStringTag"] as const),
});
export type BufferAccessorOwner = keyof typeof BUFFER_ACCESSORS;
export const bufferGetterId = (owner: BufferAccessorOwner, name: string) => `%get ${owner}.prototype.${name}%`;
/**
 * The members of each buffer prototype beyond the modelled ones: catalog data a realm holds no value of. (#7978)
 * `resize` is not among ArrayBuffer's: no buffer of the realm is resizable, so the property is absent, as the
 * feature test `ArrayBuffer.prototype.resize` reads it; (#8365) `grow` is not among SharedArrayBuffer's alike.
 */
export const BUFFER_UNMODELLED: Readonly<Record<BufferAccessorOwner, readonly string[]>> = {
  SharedArrayBuffer: ["growable", "maxByteLength"],
  ArrayBuffer: ["transfer", "transferToFixedLength", "detached", "maxByteLength", "resizable"],
  DataView: ["getBigInt64", "getBigUint64", "setBigInt64", "setBigUint64"],
  TypedArray: [],
};
/**
 * (#8070) %TypedArray.prototype%'s methods (§23.2.3) and their `length`: each a function value of the realm, whose
 * call validates its receiver (ValidateTypedArray). `toString` is %Array.prototype.toString% itself, held by reference (#8187).
 */
export const TYPED_ARRAY_METHOD_LENGTHS = Object.freeze({
  ...{ at: 1, copyWithin: 2, entries: 0, every: 1, fill: 1, filter: 1, find: 1, findIndex: 1, findLast: 1 },
  ...{ findLastIndex: 1, forEach: 1, includes: 1, indexOf: 1, join: 1, keys: 0, lastIndexOf: 1, map: 1, reduce: 1 },
  ...{ reduceRight: 1, reverse: 0, set: 1, slice: 2, some: 1, sort: 1, subarray: 2, toLocaleString: 0 },
  ...{ toReversed: 0, toSorted: 1, values: 0, with: 2 },
} as const);
export type TypedArrayMethod = keyof typeof TYPED_ARRAY_METHOD_LENGTHS;
export const TYPED_ARRAY_METHODS = Object.freeze(Object.keys(TYPED_ARRAY_METHOD_LENGTHS) as TypedArrayMethod[]);
/** (#8098) %TypedArray%'s statics (§23.2.2) and their `length`: each constructs its result from its `this`. */
export const TYPED_ARRAY_STATIC_LENGTHS = Object.freeze({ from: 1, of: 0 } as const);
export type TypedArrayStatic = keyof typeof TYPED_ARRAY_STATIC_LENGTHS;
export const TYPED_ARRAY_STATICS = Object.freeze(Object.keys(TYPED_ARRAY_STATIC_LENGTHS) as TypedArrayStatic[]);
/**
 * (#8332) Uint8Array's own statics and its prototype's own methods (ES2026, §23.3) and their `length`: no other
 * TypedArray constructor has them.
 */
export const UINT8_ARRAY_STATIC_LENGTHS = Object.freeze({ fromBase64: 1, fromHex: 1 } as const);
export type Uint8ArrayStatic = keyof typeof UINT8_ARRAY_STATIC_LENGTHS;
export const UINT8_ARRAY_STATICS = Object.freeze(Object.keys(UINT8_ARRAY_STATIC_LENGTHS) as Uint8ArrayStatic[]);
export const UINT8_ARRAY_METHOD_LENGTHS = Object.freeze({
  setFromBase64: 1,
  setFromHex: 1,
  toBase64: 0,
  toHex: 0,
} as const);
export type Uint8ArrayMethod = keyof typeof UINT8_ARRAY_METHOD_LENGTHS;
export const UINT8_ARRAY_METHODS = Object.freeze(Object.keys(UINT8_ARRAY_METHOD_LENGTHS) as Uint8ArrayMethod[]);
export const bufferGetterIds = (owners: readonly BufferAccessorOwner[]): readonly string[] =>
  owners.flatMap((owner) => BUFFER_ACCESSORS[owner].map((name) => bufferGetterId(owner, name)));
export const BUFFER_GETTER_IDS = bufferGetterIds(BUFFER_CONSTRUCTORS);
export const SHARED_BUFFER_GETTER_IDS = bufferGetterIds(SHARED_BUFFER_CONSTRUCTORS);
/** %TypedArray.prototype%'s getters (§23.2.3): `buffer`, `byteLength`, `byteOffset`, `length`. */
export const TYPED_ARRAY_GETTER_IDS = bufferGetterIds(["TypedArray"]);
const constructorIds = (names: readonly string[]): readonly string[] =>
  names.flatMap((name) => [`%${name}%`, `%${name}.prototype%`]);
/** The rows a realm holding the TypedArrays holds whole: %TypedArray%, the nine constructors, their prototypes, the getters. */
export const TYPED_ARRAY_BASE_IDS: readonly string[] = Object.freeze([
  ...constructorIds(["TypedArray", ...TYPED_ARRAY_CONSTRUCTORS]),
  ...TYPED_ARRAY_GETTER_IDS,
]);
/** (#8653) The rows a realm holding the BigInt arrays holds beside those. */
export const BIGINT_ARRAY_IDS: readonly string[] = Object.freeze(constructorIds(BIGINT_ARRAY_CONSTRUCTORS));
/** (#8653) A realm holds the BigInt arrays whole: where it holds this prototype, it holds both constructors' rows. */
export const BIGINT_ARRAY_PROTOTYPE_ID = "%BigInt64Array.prototype%";
/** (#8332) Uint8Array's own functions: a realm holds each as the program reads it, and their bodies with any of them. */
export const UINT8_ARRAY_FUNCTION_IDS: readonly string[] = Object.freeze([
  ...UINT8_ARRAY_STATICS.map((name) => `%Uint8Array.${name}%`),
  ...UINT8_ARRAY_METHODS.map((name) => `%Uint8Array.prototype.${name}%`),
]);
/**
 * Every row of the TypedArrays: the base, (#8070) %TypedArray.prototype%'s methods, (#8098) %TypedArray%'s statics and
 * (#8332) Uint8Array's own, held as the program reads them.
 */
export const TYPED_ARRAY_ROW_IDS: readonly string[] = Object.freeze([
  ...TYPED_ARRAY_BASE_IDS,
  ...TYPED_ARRAY_STATICS.map((name) => `%TypedArray.${name}%`),
  ...TYPED_ARRAY_METHODS.map((name) => `%TypedArray.prototype.${name}%`),
  ...UINT8_ARRAY_FUNCTION_IDS,
]);
