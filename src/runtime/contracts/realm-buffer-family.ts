// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) §25.1 and §25.3, (#7978) §23.2: the names, element types and contracts of the realm's buffer family, which
 * the catalog (`native-realm-catalog.ts`), the IR and the backend share. Semantic data only.
 */

import { THREAD_HOST_CONTRACT } from "../../shared/contracts/thread-host.js";
import type { RealmMethod } from "../../shared/contracts/realm-method.js";

/** Prefix before the original argument when a TypedArray length fails ToIndex. */
export const TYPED_LENGTH_PREFIX = "Invalid typed array length: ";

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
 * accessor and an element read and write. `Uint8Clamped` is a TypedArray's only. The selector the realm's bodies read is
 * a type's position in the list of its kind of view.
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
/** (#8734) The element types whose values are BigInts, each of 64 bits, signed first. */
export const BIGINT_ELEMENTS = Object.freeze(["BigInt64", "BigUint64"] as const);
export type BigIntElement = (typeof BIGINT_ELEMENTS)[number];
/** The element types of Numbers. */
export type ViewElement = Exclude<keyof typeof ELEMENT_SIZE, BigIntElement>;
export const TYPED_ARRAY_ELEMENTS = Object.freeze(
  (Object.keys(ELEMENT_SIZE) as (keyof typeof ELEMENT_SIZE)[]).filter(
    (element): element is ViewElement => !BIGINT_ELEMENTS.some((bigint) => bigint === element),
  ),
);
/**
 * The element types of a realm's TypedArrays, by position the selector its bodies and the IR read: (#8653) the BigInt
 * types last, where it holds them, so a selector past the Number types is a BigInt type's.
 */
export const realmArrayElements = (bigints: boolean): readonly (ViewElement | BigIntElement)[] =>
  bigints ? [...TYPED_ARRAY_ELEMENTS, ...BIGINT_ELEMENTS] : TYPED_ARRAY_ELEMENTS;
export const DATA_VIEW_ELEMENTS = Object.freeze(TYPED_ARRAY_ELEMENTS.filter((element) => element !== "Uint8Clamped"));
export type DataViewElement = (typeof DATA_VIEW_ELEMENTS)[number];

/** A DataView accessor is `get` or `set` of one element type. */
export type DataViewMethod = `${"get" | "set"}${DataViewElement | BigIntElement}`;
/**
 * What each accessor does: whether its values are BigInts, its element type's position in {@link BIGINT_ELEMENTS} or
 * {@link DATA_VIEW_ELEMENTS}, whether it stores, and the realm contract that reads or writes the bytes.
 */
export interface DataViewAccess {
  readonly bigint: boolean;
  readonly contract: `js.object.data-view-${"get" | "set"}${"" | "-bigint"}`;
  readonly selector: number;
  readonly stores: boolean;
}
const accessesOf = (elements: readonly string[], bigint: boolean): readonly (readonly [string, DataViewAccess])[] => {
  const values = bigint ? "-bigint" : "";
  return elements.flatMap((element, selector) => [
    [`get${element}`, { bigint, contract: `js.object.data-view-get${values}`, selector, stores: false }],
    [`set${element}`, { bigint, contract: `js.object.data-view-set${values}`, selector, stores: true }],
  ]);
};
export const DATA_VIEW_ACCESSES = Object.freeze(
  Object.fromEntries([...accessesOf(DATA_VIEW_ELEMENTS, false), ...accessesOf(BIGINT_ELEMENTS, true)]),
) as Readonly<Record<DataViewMethod, DataViewAccess>>;
/** Whether `name` is a DataView accessor of a BigInt element. */
export const accessesBigIntElement = (name: string): boolean =>
  Object.hasOwn(DATA_VIEW_ACCESSES, name) && DATA_VIEW_ACCESSES[name as DataViewMethod].bigint;
export const DATA_VIEW_METHODS = Object.freeze(Object.keys(DATA_VIEW_ACCESSES) as DataViewMethod[]);
export const DATA_VIEW_METHOD_ROWS: readonly RealmMethod[] = DATA_VIEW_METHODS.map((name) => [
  name,
  name.startsWith("set") ? 2 : 1,
  [
    "ToIndex",
    DATA_VIEW_ACCESSES[name].bigint ? "ToBigInt" : "ToNumber",
    "ToBoolean",
    name.startsWith("set") ? "SetViewValue" : "GetViewValue",
  ],
]);

/** (#8168) §25.1.5.1: ArrayBuffer.isView reads only its argument's internal slots. */
export const ARRAY_BUFFER_STATICS: readonly RealmMethod[] = [[ARRAY_BUFFER_IS_VIEW, 1, []]];

/**
 * (#8571) §25.1.6.7-8: the methods that move an ArrayBuffer's bytes into a new one and detach it, and their contract,
 * which only a realm holding one of them serves.
 */
export const BUFFER_TRANSFER_METHODS = Object.freeze(["transfer", "transferToFixedLength"] as const);
export type BufferTransferMethod = keyof typeof BUFFER_TRANSFER_MODE;
export const BUFFER_TRANSFER_IDS: readonly string[] = BUFFER_TRANSFER_METHODS.map(
  (name) => `%ArrayBuffer.prototype.${name}%`,
);
/** (#9725) How ArrayBufferCopyAndDetach makes its answer: of a fixed length, resizable as its source is, or immutable. */
export const BUFFER_TRANSFER_MODE = Object.freeze({
  transfer: 1,
  transferToFixedLength: 0,
  transferToImmutable: 2,
} as const);
/** (#9725) The methods of ArrayBuffer.prototype that answer an immutable buffer (ES2027). */
export const IMMUTABLE_BUFFER_METHODS = Object.freeze(["transferToImmutable", "sliceToImmutable"] as const);
export const IMMUTABLE_BUFFER_IDS: readonly string[] = IMMUTABLE_BUFFER_METHODS.map(
  (name) => `%ArrayBuffer.prototype.${name}%`,
);
/**
 * (#9725) The contracts only a realm that can make an immutable buffer serves: the slice into one, and whether a buffer,
 * or the one that a view is on, is immutable.
 */
export const IMMUTABLE_BUFFER_CONTRACTS = Object.freeze([
  "js.object.buffer-slice-immutable",
  "js.object.buffer-is-immutable",
] as const);
export type ImmutableBufferContract = (typeof IMMUTABLE_BUFFER_CONTRACTS)[number];
export const IMMUTABLE_BUFFER_MESSAGE = "Cannot modify an immutable ArrayBuffer";
/**
 * (#8692) §25.1.6.5, (#8929) §25.2.5.3: the method that changes the byte length of a buffer whose length varies, which
 * a realm holds only where the program names it.
 */
export const BUFFER_RESIZE_METHODS = Object.freeze({ ArrayBuffer: "resize", SharedArrayBuffer: "grow" } as const);
export const BUFFER_TRANSFER_CONTRACTS = Object.freeze(["js.object.transfer-array-buffer"] as const);
export type BufferTransferContract = (typeof BUFFER_TRANSFER_CONTRACTS)[number];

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
/** (#8734) The contracts whose values are BigInts, which only a program that reads or writes one reserves. */
export const BUFFER_BIGINT_CONTRACTS = Object.freeze([
  "js.object.data-view-get-bigint",
  "js.object.data-view-set-bigint",
] as const);
export type BufferBigIntContract = (typeof BUFFER_BIGINT_CONTRACTS)[number];
/** (#8365) The contract only a realm holding the shared buffers serves; the others take either buffer. */
export const SHARED_BUFFER_CONTRACTS = Object.freeze(Object.values(SHARED_BUFFER_CREATION));
export type SharedBufferContract = (typeof SHARED_BUFFER_CONTRACTS)[number];

/**
 * (#8168) The message of the TypeError of an operation on a detached buffer: the realm's bodies throw it, and the
 * legalization's ValidateTypedArray.
 */
export const DETACHED_BUFFER_MESSAGE = "Cannot perform this operation on a detached ArrayBuffer";

/**
 * The longest byte array the realm allocates: a longer one is the allocation's RangeError (§6.2.9.1 step 2). (#8741) An
 * engine traps, uncatchably, past its own limit, which counts the array's header (V8 in node 25: 2^30 - 25 elements).
 */
export const MAX_BYTE_LENGTH = 2 ** 30 - 2 ** 16;

/** (#7978) The TypedArray constructors of Number elements, by element type. */
export type TypedArrayConstructor = `${ViewElement}Array`;
export const TYPED_ARRAY_CONSTRUCTORS = Object.freeze(
  TYPED_ARRAY_ELEMENTS.map((element): TypedArrayConstructor => `${element}Array`),
);
/** (#8653) The TypedArray constructors of BigInt elements, a family beside the TypedArrays: only a program that names one holds it. */
export type BigIntArrayConstructor = `${BigIntElement}Array`;
export const BIGINT_ARRAY_CONSTRUCTORS = Object.freeze(
  BIGINT_ELEMENTS.map((element): BigIntArrayConstructor => `${element}Array`),
);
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
 * (#9450) Where `js.object.typed-array-copy` ends: in front of a count, or behind the last element of one of the two.
 * (#9475) With the count of a clone, it copies what the source holds before the first store.
 */
export const TYPED_ARRAY_COPY_END = {
  count: 0,
  "target length": 1,
  "source length": 2,
  "count of a clone": 3,
} as const;

/** (#9490) What `js.object.typed-array-search` looks for: the method whose elements and answer it has. */
export const TYPED_ARRAY_SEARCH = { indexOf: 0, lastIndexOf: 1, includes: 2 } as const;
export type TypedArraySearch = keyof typeof TYPED_ARRAY_SEARCH;

/**
 * The realm contracts the TypedArrays' functions serve: construction, a view's window, the write of a converted
 * element, the element index a key names on an object (`typed-array-key`, the integer-indexed exotic object's
 * CanonicalNumericIndexString), a TypedArray's builtinTag, (#8070) its [[ArrayLength]] (`typed-array-count`), the
 * slots a new TypedArray on the same buffer reads ((#8098) its element type, its [[ViewedArrayBuffer]] and the byte
 * offset of an element), (#9450) a copy of elements between two (`typed-array-copy`), (#9490) the index of an
 * element equal to a Number (`typed-array-search`), (#9494) an element repeated behind itself (`typed-array-fill`),
 * (#8168) IsTypedArrayOutOfBounds, the read and the write of a Number element of a value that may be a TypedArray, the
 * read of its `length`, what a loop holds of its arrays (`typed-array-held-…` and `steady-…`), and (#8332) a
 * Uint8Array's text forms ({@link UINT8_ARRAY_TEXT_CONTRACTS}).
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
  "js.object.typed-array-copy",
  "js.object.typed-array-search",
  "js.object.typed-array-fill",
  "js.object.typed-array-out-of-bounds",
  "js.object.typed-array-read-number",
  "js.object.typed-array-write-number",
  "js.object.typed-array-read-length",
  "js.object.typed-array-held-length",
  "js.object.typed-array-held-elements",
  "js.object.typed-array-held-read",
  "js.object.typed-array-held-write",
  "js.object.steady-length",
  "js.object.steady-elements",
  "js.object.steady-number",
  ...UINT8_ARRAY_TEXT_CONTRACTS,
] as const);
export type TypedArrayContract = (typeof TYPED_ARRAY_CONTRACTS)[number];
/**
 * (#8653) The contract only a realm holding the BigInt arrays serves: the write of an element of either content type,
 * whose value the caller converted by the TypedArray's.
 */
export const BIGINT_ARRAY_CONTRACTS = Object.freeze(["js.object.typed-array-set-converted"] as const);
/**
 * (#8692) The contracts of a buffer whose length varies: AllocateArrayBuffer under a maximum length (NaN: a fixed
 * length), the TypeError of an operation on a buffer of a fixed length, the resize, whether a view follows its
 * buffer's length, and IsTypedArrayFixedLength. A realm serves those its program calls; one that creates such a buffer
 * gives every view of the realm its live window.
 */
export const VARYING_BUFFER_CREATION = Object.freeze({
  ArrayBuffer: "js.object.create-resizable-array-buffer",
  SharedArrayBuffer: "js.object.create-growable-shared-array-buffer",
} as const);
/** The option that asks for such a buffer (§25.1.3.7), and the getter of its maximum. */
export const MAX_BYTE_LENGTH_KEY = "maxByteLength";
export const BUFFER_RESIZE_CONTRACTS = Object.freeze([
  VARYING_BUFFER_CREATION.ArrayBuffer,
  "js.object.require-resizable-array-buffer",
  "js.object.resize-array-buffer",
  "js.object.view-tracks-length",
  "js.object.view-fixed-length",
] as const);
export type BufferResizeContract = (typeof BUFFER_RESIZE_CONTRACTS)[number];
/** (#8929) Those that only a realm holding the shared buffers serves; the others take either buffer. */
export const SHARED_BUFFER_RESIZE_CONTRACTS = Object.freeze([
  VARYING_BUFFER_CREATION.SharedArrayBuffer,
  "js.object.grow-shared-array-buffer",
] as const);
export type SharedBufferResizeContract = (typeof SHARED_BUFFER_RESIZE_CONTRACTS)[number];
/** (#10122) What a program calls whose shared buffers lie in a memory with other programs; any other calls none of them. */
export const SHARED_MEMORY_CONTRACTS = Object.freeze([
  "js.object.shared-buffer-name",
  "js.object.shared-buffer-named",
  "js.object.shared-element-replace",
  "js.object.shared-element-wait",
  "js.object.shared-element-notify",
  "js.object.shared-waiter-woken",
  "js.object.shared-waiter-leave",
  "js.object.shared-mail",
  "js.object.shared-mail-wait",
  THREAD_HOST_CONTRACT,
] as const);
export type SharedMemoryContract = (typeof SHARED_MEMORY_CONTRACTS)[number];
export const BUFFER_FAMILY_CONTRACTS = Object.freeze([
  ...BUFFER_CONTRACTS,
  ...BUFFER_BIGINT_CONTRACTS,
  ...TYPED_ARRAY_CONTRACTS,
  ...BIGINT_ARRAY_CONTRACTS,
  ...SHARED_BUFFER_CONTRACTS,
  ...BUFFER_TRANSFER_CONTRACTS,
  ...IMMUTABLE_BUFFER_CONTRACTS,
  ...BUFFER_RESIZE_CONTRACTS,
  ...SHARED_BUFFER_RESIZE_CONTRACTS,
  ...SHARED_MEMORY_CONTRACTS,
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
/**
 * (#8571) The getters beside {@link BUFFER_ACCESSORS} a realm holds only where the program names them, as it holds the
 * methods (§25.1.6.2-4, §25.2.5.4-5).
 */
export const NAMED_BUFFER_ACCESSORS = Object.freeze({
  ArrayBuffer: Object.freeze(["detached", "maxByteLength", "resizable", "immutable"] as const),
  SharedArrayBuffer: Object.freeze(["growable", "maxByteLength"] as const),
  DataView: Object.freeze([] as const),
  TypedArray: Object.freeze([] as const),
});
export type NamedBufferAccessor = (typeof NAMED_BUFFER_ACCESSORS)[BufferAccessorOwner][number];
export const bufferGetterId = (owner: BufferAccessorOwner, name: string) => `%get ${owner}.prototype.${name}%`;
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
/** The ids of `owners`' getters in `accessors`: those a realm always holds, or {@link NAMED_BUFFER_ACCESSORS}. */
export const bufferGetterIds = (
  owners: readonly BufferAccessorOwner[],
  accessors: Readonly<Record<BufferAccessorOwner, readonly string[]>> = BUFFER_ACCESSORS,
): readonly string[] => owners.flatMap((owner) => accessors[owner].map((name) => bufferGetterId(owner, name)));
export const BUFFER_GETTER_IDS = bufferGetterIds(BUFFER_CONSTRUCTORS);
export const NAMED_BUFFER_GETTER_IDS = bufferGetterIds(BUFFER_CONSTRUCTORS, NAMED_BUFFER_ACCESSORS);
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
