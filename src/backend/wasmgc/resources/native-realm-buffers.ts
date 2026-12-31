// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The buffers of a realm that holds the buffer family (`ArrayBuffer`, `DataView`, where it holds them (#7978)
 * the TypedArrays and (#8365) `SharedArrayBuffer`): the carrier all share, a subtype of the ordinary object, the
 * functions that serve the family's contracts and the prototypes' getters, which the kernel's entries call
 * (`NativeBuiltinFunctionDependencies.algorithms`), and a TypedArray's internal methods, which the kernel entries a
 * TypedArray changes ask first ({@link withTypedArrayAccessOf}). Reserved before the kernel, which admits the subtype,
 * and filled once the kernel they read exists. The bodies are `realm-buffer-bodies.ts`, `realm-typed-array-*.ts` and `realm-uint8-array-*.ts`.
 */
import type { RealmBrand } from "../../../shared/contracts/realm-brands.js";
import { irIntrinsicFuncRef } from "../../../ir/core/callable-bindings.js";
import { asVal, type IrType } from "../../../ir/core/types.js";
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
import { irOrdinaryObjectCallableDeclaration } from "../../../ir/runtime/ordinary-object-callables.js";
import { GENERATOR_PROTOTYPE_ID, REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  BUFFER_ACCESSORS,
  BUFFER_BIGINT_CONTRACTS,
  BUFFER_CONTRACTS,
  BUFFER_RESIZE_CONTRACTS,
  BUFFER_TRANSFER_CONTRACTS,
  BUFFER_TRANSFER_IDS,
  IMMUTABLE_BUFFER_CONTRACTS,
  IMMUTABLE_BUFFER_IDS,
  NAMED_BUFFER_ACCESSORS,
  VARYING_BUFFER_CREATION,
  SHARED_ARRAY_BUFFER_PROTOTYPE_ID,
  SHARED_BUFFER_CONTRACTS,
  SHARED_BUFFER_RESIZE_CONTRACTS,
  SHARED_MEMORY_CONTRACTS,
  TYPED_ARRAY_PROTOTYPE_ID,
  UINT8_ARRAY_FUNCTION_IDS,
  TYPED_ARRAY_CONTRACTS,
  UINT8_ARRAY_TEXT_CONTRACTS,
  BIGINT_ARRAY_CONTRACTS,
  BIGINT_ARRAY_PROTOTYPE_ID,
  realmArrayElements,
  bufferGetterId,
  type BufferAccessorOwner,
  type BufferBigIntContract,
  type BufferContract,
  type BufferFamilyContract,
  type BufferResizeContract,
  type SharedBufferResizeContract,
  type BufferTransferContract,
  type ImmutableBufferContract,
  type SharedBufferContract,
  type TypedArrayContract,
} from "../../../runtime/contracts/realm-buffer-family.js";
import type { BigIntCarrierTypes } from "../../../runtime/wasmgc/values/bigint-carrier-body.js";
import {
  buildDataViewGetBigIntDefinition,
  buildDataViewSetBigIntDefinition,
} from "../../../runtime/wasmgc/values/bigint-element-bodies.js";
import { builtinTypeError, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  buildBufferSliceLength,
  buildBufferSliceCopy,
  buildByteBufferCreateDefinition,
  buildArrayBufferDetachDefinition,
  buildArrayBufferTransferDefinition,
  buildBufferGetterDefinition,
  buildDataViewCreateDefinition,
  buildDataViewGetDefinition,
  buildDataViewLengthDefinition,
  buildDataViewSetDefinition,
  buildToIndexDefinition,
  packedElementSizes,
  type Definition,
  type CarrierOperands,
  type RealmBufferOperands,
  type SharedMemoryAccess,
} from "../../../runtime/wasmgc/values/realm-buffer-bodies.js";
import {
  buildSharedByteLengthDefinition,
  buildSharedCopyDefinition,
  buildSharedReadDefinition,
  buildSharedWriteDefinition,
  SHARED_MEMORY_BODIES,
  type SharedMemoryOperands,
} from "../../../runtime/wasmgc/values/shared-memory-bodies.js";
import {
  buildImmutableSliceDefinition,
  buildIsImmutableDefinition,
} from "../../../runtime/wasmgc/values/realm-immutable-buffer-bodies.js";
import {
  buildConvertedElementSetDefinition,
  buildElementGetDefinition,
  type RealmBigIntArrayOperands,
} from "../../../runtime/wasmgc/values/realm-bigint-array-bodies.js";
import {
  buildBufferResizeDefinition,
  buildRequireResizableDefinition,
  buildVaryingBufferCreateDefinition,
  buildSharedBufferGrowDefinition,
  buildViewByteLengthDefinition,
  buildViewFixedLengthDefinition,
  buildViewTracksLengthDefinition,
} from "../../../runtime/wasmgc/values/realm-buffer-resize-bodies.js";
import {
  buildElementDefineDefinition,
  buildElementIntegrityDefinition,
  buildOwnElementCountDefinition,
  buildOwnElementDefinition,
  PROTOTYPE_LINK,
  withTypedArrayAccess,
  type TypedArrayAccess,
  type TypedArrayAccessOperands,
} from "../../../runtime/wasmgc/values/realm-typed-array-access.js";
import {
  buildElementHolderDefinition,
  recordTypedArrayLink,
} from "../../../runtime/wasmgc/values/realm-typed-array-chain.js";
import {
  buildHeldLengthDefinition,
  buildTypedArrayReadLengthDefinition,
  type HeldLengthOperands,
  type TypedArrayLengthOperands,
} from "../../../runtime/wasmgc/values/typed-array-length-read.js";
import {
  buildHeldReadDefinition,
  buildHeldWriteDefinition,
  buildTypedArrayBufferDefinition,
  buildTypedArrayByteOffsetDefinition,
  buildTypedArrayCountDefinition,
  buildTypedArrayCreateDefinition,
  buildTypedArrayElementDefinition,
  buildTypedArrayGetDefinition,
  buildReadNumberContract,
  buildElementReadDefinition,
  buildWriteNumberContract,
  buildWriteNumberDefinition,
  buildTypedArrayLengthDefinition,
  buildTypedArrayOutOfBoundsDefinition,
  buildTypedArraySetDefinition,
  buildTypedArrayTagDefinition,
  buildTypedArrayNameGetter,
  buildTypedArrayViewDefinition,
  type NumberElementOperands,
  type RealmTypedArrayOperands,
} from "../../../runtime/wasmgc/values/realm-typed-array-bodies.js";
import {
  buildSteadyElements,
  buildSteadyLength,
  buildSteadyNumber,
  type SteadyArrayOperands,
} from "../../../runtime/wasmgc/values/steady-array-bodies.js";
import { buildHeldElementsDefinition } from "../../../runtime/wasmgc/values/typed-array-held-bytes.js";
import { buildTypedArrayCopyDefinition } from "../../../runtime/wasmgc/values/realm-typed-array-copy.js";
import { buildTypedArrayFillDefinition } from "../../../runtime/wasmgc/values/realm-typed-array-fill.js";
import { buildTypedArraySearchDefinition } from "../../../runtime/wasmgc/values/realm-typed-array-search.js";
import {
  buildTypedArrayKeyDefinition,
  type TypedArrayKeyOperands,
} from "../../../runtime/wasmgc/values/realm-typed-array-keys.js";
import {
  buildUint8ArrayDecodeDefinition,
  buildUint8ArrayDecodedLengthDefinition,
} from "../../../runtime/wasmgc/values/realm-uint8-array-decode.js";
import { buildUint8ArrayEncodeDefinition } from "../../../runtime/wasmgc/values/realm-uint8-array-encode.js";
import { SHARED_BYTES, type SharedBytesFunction, sharedBytesStub } from "../../../shared/contracts/shared-bytes.js";
import { takesIndex } from "../../../shared/contracts/index-operations.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { NativeBigIntReservations } from "./native-bigint.js";
import { bigIntCarriers } from "./native-bigint-operator-rows.js";
import type { NativeRealmArrays } from "./native-realm-arrays.js";
import { realmErrorThrow } from "./native-realm-error-throw.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectStorageReservations } from "./native-object-storage.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";
import type { NativeStringEqualityReservations } from "./native-string-equality.js";
import type { NativeValueReservations } from "./native-values.js";
import { firstSlot, reserveSlotCarrier } from "./native-slot-carriers.js";

const EXT: ValType = { kind: "externref" };
const I32: ValType = { kind: "i32" };
const I64: ValType = { kind: "i64" };
const F64: ValType = { kind: "f64" };

/** The body of each of the buffers' contracts; its signature is the one the IR declares for it. */
const BUFFER_BODIES: Readonly<
  Record<
    | BufferContract
    | SharedBufferContract
    | BufferTransferContract
    | ImmutableBufferContract
    | BufferResizeContract
    | SharedBufferResizeContract,
    (d: RealmBufferOperands) => ReturnType<typeof buildToIndexDefinition>
  >
> = {
  "js.object.to-index": buildToIndexDefinition,
  "js.object.create-array-buffer": (d) => buildByteBufferCreateDefinition(d, "arrayBuffer"),
  "js.object.create-data-view": buildDataViewCreateDefinition,
  "js.object.data-view-length": buildDataViewLengthDefinition,
  "js.object.data-view-get": buildDataViewGetDefinition,
  "js.object.data-view-set": buildDataViewSetDefinition,
  "js.object.buffer-slice-length": buildBufferSliceLength,
  "js.object.buffer-slice-copy": buildBufferSliceCopy,
  "js.object.detach-array-buffer": buildArrayBufferDetachDefinition,
  "js.object.create-shared-array-buffer": (d) => buildByteBufferCreateDefinition(d, "sharedArrayBuffer"),
  "js.object.transfer-array-buffer": buildArrayBufferTransferDefinition,
  "js.object.buffer-slice-immutable": buildImmutableSliceDefinition,
  "js.object.buffer-is-immutable": buildIsImmutableDefinition,
  "js.object.create-resizable-array-buffer": (d) => buildVaryingBufferCreateDefinition(d, "arrayBuffer"),
  "js.object.require-resizable-array-buffer": buildRequireResizableDefinition,
  "js.object.resize-array-buffer": buildBufferResizeDefinition,
  "js.object.view-tracks-length": buildViewTracksLengthDefinition,
  "js.object.view-fixed-length": buildViewFixedLengthDefinition,
  "js.object.create-growable-shared-array-buffer": (d) => buildVaryingBufferCreateDefinition(d, "sharedArrayBuffer"),
  "js.object.grow-shared-array-buffer": buildSharedBufferGrowDefinition,
};
const BIGINT_BODIES: Readonly<
  Record<
    BufferBigIntContract,
    (d: RealmBufferOperands, types: BigIntCarrierTypes) => ReturnType<typeof buildToIndexDefinition>
  >
> = {
  "js.object.data-view-get-bigint": buildDataViewGetBigIntDefinition,
  "js.object.data-view-set-bigint": buildDataViewSetBigIntDefinition,
};
type TypedArrayOperands = HeldLengthOperands &
  TypedArrayKeyOperands &
  NumberElementOperands &
  TypedArrayLengthOperands &
  SteadyArrayOperands;
const TYPED_ARRAY_BODIES: Readonly<
  Record<TypedArrayContract, (d: TypedArrayOperands) => ReturnType<typeof buildToIndexDefinition>>
> = {
  "js.object.create-typed-array": buildTypedArrayCreateDefinition,
  "js.object.create-typed-array-view": buildTypedArrayViewDefinition,
  "js.object.typed-array-length": buildTypedArrayLengthDefinition,
  "js.object.typed-array-set": buildTypedArraySetDefinition,
  "js.object.typed-array-key": buildTypedArrayKeyDefinition,
  "js.object.typed-array-tag": buildTypedArrayTagDefinition,
  "js.object.typed-array-count": buildTypedArrayCountDefinition,
  "js.object.typed-array-element": buildTypedArrayElementDefinition,
  "js.object.typed-array-buffer": buildTypedArrayBufferDefinition,
  "js.object.typed-array-byte-offset": buildTypedArrayByteOffsetDefinition,
  "js.object.typed-array-copy": buildTypedArrayCopyDefinition,
  "js.object.typed-array-search": buildTypedArraySearchDefinition,
  "js.object.typed-array-fill": buildTypedArrayFillDefinition,
  "js.object.typed-array-out-of-bounds": buildTypedArrayOutOfBoundsDefinition,
  "js.object.typed-array-read-number": buildReadNumberContract,
  "js.object.typed-array-write-number": buildWriteNumberContract,
  "js.object.typed-array-read-length": buildTypedArrayReadLengthDefinition,
  "js.object.typed-array-held-length": buildHeldLengthDefinition,
  "js.object.typed-array-held-elements": buildHeldElementsDefinition,
  "js.object.typed-array-held-read": buildHeldReadDefinition,
  "js.object.typed-array-held-write": buildHeldWriteDefinition,
  "js.object.steady-length": buildSteadyLength,
  "js.object.steady-elements": buildSteadyElements,
  "js.object.steady-number": buildSteadyNumber,
  "js.object.uint8-array-decoded-length": buildUint8ArrayDecodedLengthDefinition,
  "js.object.uint8-array-decode": buildUint8ArrayDecodeDefinition,
  "js.object.uint8-array-encode": buildUint8ArrayEncodeDefinition,
};
const declared = (types: readonly IrType[]): ValType[] => types.map((type) => asVal(type)!);
const declaration = (feature: OrdinaryObjectRuntimeFeature) =>
  irOrdinaryObjectCallableDeclaration(irIntrinsicFuncRef(feature))!;

/** Each prototype getter: its catalog id, the brand its receiver carries and the slot it answers. */
const OWNER_BRAND: Readonly<Record<BufferAccessorOwner, RealmBrand>> = {
  ArrayBuffer: REALM_BRAND.arrayBuffer,
  SharedArrayBuffer: REALM_BRAND.sharedArrayBuffer,
  DataView: REALM_BRAND.dataView,
  TypedArray: REALM_BRAND.typedArray,
};
const GETTERS = (["ArrayBuffer", "DataView", "TypedArray", "SharedArrayBuffer"] as const).flatMap((owner) =>
  [...BUFFER_ACCESSORS[owner], ...NAMED_BUFFER_ACCESSORS[owner]].map((slot) => ({
    id: bufferGetterId(owner, slot),
    name: `get-${owner}-${slot}`,
    brand: OWNER_BRAND[owner],
    slot,
  })),
);

/**
 * (#7978) The kernel entries a TypedArray changes, and how (`realm-typed-array-access.ts`). `js.object.delete` binds the
 * kernel's own function, so its arm is a function of its own ({@link TypedArrayFunctions}`.delete`).
 */
const TYPED_ARRAY_ACCESS: Readonly<Partial<Record<OrdinaryObjectRuntimeFeature, TypedArrayAccess>>> = {
  "js.object.get": "get",
  "js.object.get-index": "get",
  "js.object.set": "set",
  "js.object.set-index": "set",
  "js.object.has": "has",
  "js.object.has-index": "has",
  "js.object.has-own": "has-own",
  "js.object.reflect-array-length": "element-unmodelled",
  "js.object.descriptor-define": "element-unmodelled",
  "js.object.define-element-data": "element-unmodelled",
  "js.object.set-integrity": "integrity",
  "js.object.create-with-prototype": "prototype-of-new",
  "js.object.set-prototype-link": "prototype-of-object",
  "js.object.link-constructor-heritage": "prototype-of-object",
  "js.object.delete": "delete",
  "js.object.delete-index": "delete",
};

/**
 * (#7978) The TypedArrays' own functions beside their contracts: an element read, (#8902) what the kernel's own-property
 * functions ask, [[Delete]], SetIntegrityLevel where the program calls it, and the named aborts.
 */
interface TypedArrayFunctions {
  readonly elementGet: FunctionReservation;
  /** The read of a Number element at an index that is valid. */
  readonly readElement: FunctionReservation;
  /** (#9058) The write of a Number element behind its contract. */
  readonly writeNumber: FunctionReservation;
  readonly ownElements: { readonly descriptor: FunctionReservation; readonly count: FunctionReservation };
  readonly define: FunctionReservation;
  readonly delete: FunctionReservation;
  readonly integrity?: FunctionReservation;
  readonly unconvertedWrite: FunctionReservation;
  readonly unmodelled: FunctionReservation;
  /** (#9247) Where the program links objects to a [[Prototype]]: `realm-typed-array-chain.ts`. */
  readonly chain?: { readonly linked: GlobalReservation; readonly holder: FunctionReservation };
  readonly undecidedKey: FunctionReservation;
}

export interface NativeRealmBuffers {
  readonly carrier: TypeReservation;
  /** (#8480) The index of the carrier's first private slot. */
  readonly firstSlot: number;
  readonly bytes: TypeReservation;
  /** The contracts the realm serves: the buffers', the TypedArrays' where it holds them, Uint8Array's text likewise. */
  readonly contracts: Readonly<Partial<Record<BufferFamilyContract, FunctionReservation>>>;
  /** The getters' functions by catalog id: the kernel's `algorithms`. */
  readonly algorithms: Readonly<Record<string, FunctionReservation>>;
  readonly typedArrays?: TypedArrayFunctions;
  /** (#8653) The realm's BigInt carrier, where it holds the BigInt arrays. */
  readonly bigints?: NativeBigIntReservations;
  /** (#8692) The live window of a view, where the program can make a resizable buffer. */
  readonly viewByteLength?: FunctionReservation;
  /** (#9725) The realm holds a function that makes an immutable buffer. */
  readonly immutables: boolean;
  readonly alwaysAttached: boolean;
  /** (#10122) Where the program shares its buffers' bytes with others. */
  readonly shared?: SharedMemoryFunctions;
}

/** (#10122) The access to such bytes, and what the finished program imports for it. */
interface SharedMemoryFunctions {
  readonly read: FunctionReservation;
  readonly write: FunctionReservation;
  readonly copy: FunctionReservation;
  readonly byteLength: FunctionReservation;
  readonly host: Readonly<Record<SharedBytesFunction, FunctionReservation>>;
}
const SHARED_BYTES_FUNCTIONS = Object.keys(SHARED_BYTES) as SharedBytesFunction[];
const perSharedBytesFunction = <T>(of: (name: SharedBytesFunction) => T) =>
  Object.fromEntries(SHARED_BYTES_FUNCTIONS.map((name) => [name, of(name)])) as Record<SharedBytesFunction, T>;

/**
 * What the realm reserves beyond the buffers' base follows from `held`, the catalog ids of the rows it holds, and
 * `features`, the contracts the program calls. `bigints`: the carrier the elements of the BigInt arrays box to.
 */
export function reserveNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
  held: ReadonlySet<string>,
  features: readonly string[],
  bigints: NativeBigIntReservations,
): NativeRealmBuffers {
  const holds = (...ids: readonly string[]) => ids.some((id) => held.has(id));
  const shares = SHARED_MEMORY_CONTRACTS.some((name) => features.includes(name));
  // A buffer of another program may grow.
  const varies = shares || Object.values(VARYING_BUFFER_CREATION).some((name) => features.includes(name));
  const holdsTypedArrays = holds(TYPED_ARRAY_PROTOTYPE_ID);
  const holdsBigIntArrays = holds(BIGINT_ARRAY_PROTOTYPE_ID);
  const immutables = holds(...IMMUTABLE_BUFFER_IDS);
  const transfers = holds(...BUFFER_TRANSFER_IDS) || immutables;
  const uint8ArrayText = holds(...UINT8_ARRAY_FUNCTION_IDS);
  const bytes = tx.reserveType(key + ":buffers:bytes", {
    kind: "array",
    name: "$RealmBytes",
    element: { kind: "i8" },
    mutable: true,
  });
  const carrier = reserveSlotCarrier(tx, key + ":buffers:carrier", "$RealmBuffer", object, [
    { name: "[[ArrayBufferData]]", type: { kind: "ref_null", typeIdx: bytes.typeIndex }, mutable: true },
    { name: "[[ViewedArrayBuffer]]", type: EXT, mutable: false },
    { name: "[[ByteOffset]]", type: I32, mutable: false },
    { name: "[[ByteLength]]", type: I32, mutable: true },
    { name: "[[TypedArrayName]]", type: I32, mutable: false },
  ]);
  const viewType: ValType = { kind: "ref_null", typeIdx: carrier.typeIndex };
  const reserve = (name: string, params: readonly ValType[], results: readonly ValType[]) =>
    tx.reserveFunction(`${key}:buffers:${name}`, `__realm_buffer_${name}`, {
      params: [...params],
      results: [...results],
    });
  // (#8332) Only Uint8Array's own functions call the text contracts: a realm that holds none reserves none.
  const reached = (name: TypedArrayContract): boolean =>
    uint8ArrayText || !UINT8_ARRAY_TEXT_CONTRACTS.some((text) => text === name);
  const contracts = [
    ...BUFFER_CONTRACTS,
    ...(holdsTypedArrays ? TYPED_ARRAY_CONTRACTS.filter(reached) : []),
    ...(holds(SHARED_ARRAY_BUFFER_PROTOTYPE_ID) ? SHARED_BUFFER_CONTRACTS : []),
    ...(transfers ? BUFFER_TRANSFER_CONTRACTS : []),
    ...(immutables ? IMMUTABLE_BUFFER_CONTRACTS : []),
    ...(holdsBigIntArrays ? BIGINT_ARRAY_CONTRACTS : []),
    ...[
      ...BUFFER_BIGINT_CONTRACTS,
      ...BUFFER_RESIZE_CONTRACTS,
      ...SHARED_BUFFER_RESIZE_CONTRACTS,
      ...SHARED_MEMORY_CONTRACTS,
    ].filter((name) => features.includes(name)),
  ];
  const abort = (name: string) => reserve(name, [], []);
  // A generator function's own `prototype` is its generators' [[Prototype]]: that link is no contract's.
  const linksPrototypes =
    holds(GENERATOR_PROTOTYPE_ID) ||
    Object.entries(TYPED_ARRAY_ACCESS).some(
      ([contract, access]) => access in PROTOTYPE_LINK && features.includes(contract),
    );
  return Object.freeze({
    carrier,
    firstSlot: firstSlot(object),
    bytes,
    contracts: Object.freeze(
      Object.fromEntries(
        contracts.map((name) => {
          const { params, results } = declaration(name);
          return [name, reserve(name, declared(params), declared(results))];
        }),
      ),
    ),
    algorithms: Object.freeze(
      Object.fromEntries(
        GETTERS.filter(({ id }) => holds(id)).map(({ id, name }) => [id, reserve(name, [EXT], [EXT])]),
      ),
    ),
    immutables,
    alwaysAttached: !transfers && !features.includes("js.object.detach-array-buffer"),
    ...(varies && {
      viewByteLength: reserve("view-byte-length", [viewType], [I32]),
    }),
    ...(shares && {
      shared: Object.freeze({
        read: reserve("shared-read", [viewType, I32, I32], [I64]),
        write: reserve("shared-write", [viewType, I32, I32, I64], []),
        copy: reserve("shared-copy", [viewType, I32, viewType, I32, I32], []),
        byteLength: reserve("shared-byte-length", [viewType], [I32]),
        host: perSharedBytesFunction((name) => {
          const { params, results } = SHARED_BYTES[name];
          const typeOf = (kind: (typeof params)[number] | (typeof results)[number]): ValType => ({ kind });
          return reserve(sharedBytesStub(name), params.map(typeOf), results.map(typeOf));
        }),
      }),
    }),
    ...(holdsTypedArrays && {
      typedArrays: Object.freeze({
        elementGet: reserve("typed-array-element-get", [EXT, F64], [EXT]),
        readElement: reserve("typed-array-element-read", [viewType, I32], [F64]),
        writeNumber: reserve("typed-array-number-write", [EXT, F64, F64], [I32]),
        ownElements: Object.freeze({
          descriptor: reserve("typed-array-own-element", [EXT, EXT], [I32, EXT]),
          count: reserve("typed-array-own-element-count", [EXT], [I32]),
        }),
        define: reserve("typed-array-element-define", [EXT, EXT, EXT, F64], [I32]),
        delete: reserve("typed-array-delete", [EXT, EXT], [I32]),
        ...(features.includes("js.object.set-integrity") && {
          integrity: reserve("typed-array-integrity", [EXT, I32], []),
        }),
        ...(linksPrototypes && {
          chain: Object.freeze({
            linked: tx.reserveGlobal(key + ":buffers:typed-array-linked", "__typed_array_linked", I32, true),
            holder: reserve("typed-array-element-holder", [EXT, EXT], [EXT]),
          }),
        }),
        unconvertedWrite: abort("typed-array-element-write-of-an-unconverted-value"),
        unmodelled: abort("typed-array-internal-method-the-realm-does-not-model"),
        undecidedKey: abort("typed-array-numeric-key-that-only-tostring-decides"),
      }),
    }),
    ...(holdsBigIntArrays && { bigints }),
  });
}

const [CONVERTED_SET] = BIGINT_ARRAY_CONTRACTS;
const elementSizesOf = ({ bigints }: NativeRealmBuffers): number =>
  packedElementSizes(realmArrayElements(bigints !== undefined));

const realmSharedAccess = ({ read, write, copy, byteLength, host }: SharedMemoryFunctions): SharedMemoryAccess => ({
  read: read.handle,
  write: write.handle,
  copy: copy.handle,
  byteLength: byteLength.handle,
  maxByteLength: host.maxByteLength.handle,
});

/** What an access to the slots of the realm's buffers and views needs. */
export const realmBufferCarrier = (buffers: NativeRealmBuffers): CarrierOperands => ({
  bufferTypeIdx: buffers.carrier.typeIndex,
  firstSlot: buffers.firstSlot,
  elementSizes: elementSizesOf(buffers),
  viewByteLength: buffers.viewByteLength?.handle,
  immutables: buffers.immutables,
  alwaysAttached: buffers.alwaysAttached,
  shared: buffers.shared && realmSharedAccess(buffers.shared),
});

const typedArrayFunctions = (typed?: TypedArrayFunctions): readonly FunctionReservation[] => {
  if (!typed) return [];
  const { ownElements, chain, ...functions } = typed;
  return [...Object.values(functions), ...Object.values(ownElements), ...(chain ? [chain.holder] : [])];
};

const sharedMemoryFunctions = (shared?: SharedMemoryFunctions): readonly FunctionReservation[] => {
  if (!shared) return [];
  const { host, ...functions } = shared;
  return [...Object.values(functions), ...Object.values(host)];
};

export const nativeRealmBufferInventory = (buffers: NativeRealmBuffers) => ({
  functions: [
    ...Object.values(buffers.contracts),
    ...Object.values(buffers.algorithms),
    ...typedArrayFunctions(buffers.typedArrays),
    ...(buffers.viewByteLength ? [buffers.viewByteLength] : []),
    ...sharedMemoryFunctions(buffers.shared),
  ],
  types: [buffers.bytes, buffers.carrier],
  globals: buffers.typedArrays?.chain ? [buffers.typedArrays.chain.linked] : [],
});

/** What the bodies read beyond the kernel: the realm's strings and arrays, and its Number, Boolean and BigInt carriers. */
export interface RealmBufferDependencies {
  readonly arrays?: NativeRealmArrays;
  readonly bigints: NativeBigIntReservations;
  readonly flatten: NativeStringFlattenReservations;
  readonly storage: NativeObjectStorageReservations;
  readonly values: NativeValueReservations;
  readonly equality: NativeStringEqualityReservations;
  readonly numberToString: FunctionReservation | undefined;
}

export function fillNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  buffers: NativeRealmBuffers,
  kernel: NativeBuiltinFunctionReservations,
  { arrays, bigints, flatten, storage, values, equality, numberToString }: RealmBufferDependencies,
): void {
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const heldPrototype = (name: string) => d.objects.find(({ id }) => id === `%${name}.prototype%`)?.global;
  const prototype = (name: string): number => heldPrototype(name)!;
  const operands: RealmBufferOperands = {
    objectTypeIdx: d.objectTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    ...realmBufferCarrier(buffers),
    bytesTypeIdx: buffers.bytes.typeIndex,
    initializer: d.initializer,
    prototypes: {
      arrayBuffer: prototype("ArrayBuffer"),
      dataView: prototype("DataView"),
      sharedArrayBuffer: heldPrototype("SharedArrayBuffer"),
    },
    boxNumber: d.boxNumber,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    throwRangeError: realmErrorThrow("RangeError")(d, kernel),
  };
  const fill = (handle: FunctionReservation | undefined, definition: { locals: LocalDef[]; body: NeutralInstr[] }) =>
    tx.fillFunction(handle!, definition);
  for (const name of [
    ...BUFFER_CONTRACTS,
    ...SHARED_BUFFER_CONTRACTS,
    ...BUFFER_TRANSFER_CONTRACTS,
    ...IMMUTABLE_BUFFER_CONTRACTS,
    ...BUFFER_RESIZE_CONTRACTS,
    ...SHARED_BUFFER_RESIZE_CONTRACTS,
  ])
    if (buffers.contracts[name] && !(buffers.shared && name in SHARED_MEMORY_BODIES))
      fill(buffers.contracts[name], BUFFER_BODIES[name](operands));
  if (buffers.shared) fillSharedMemory(buffers, { ...operands, ...sharedMemoryOperands(buffers, values) }, fill);
  if (buffers.viewByteLength) fill(buffers.viewByteLength, buildViewByteLengthDefinition(operands));
  for (const name of BUFFER_BIGINT_CONTRACTS)
    if (buffers.contracts[name]) fill(buffers.contracts[name], BIGINT_BODIES[name](operands, bigIntCarriers(bigints)));
  for (const { id, brand, slot } of GETTERS)
    if (slot !== "Symbol.toStringTag" && buffers.algorithms[id])
      fill(buffers.algorithms[id], buildBufferGetterDefinition(operands, brand, slot));
  const typed = buffers.typedArrays;
  if (!typed) return;
  const layout = flatten.stringPack.layout;
  const contract = (name: TypedArrayContract) => buffers.contracts[name]!.handle;
  const typedOperands: TypedArrayOperands = {
    ...operands,
    typedArrayPrototypes: new Map(
      realmArrayElements(buffers.bigints !== undefined).map((element) => [element, prototype(`${element}Array`)]),
    ),
    undefinedValue: builtinUndefined(d),
    text: d.text,
    arrayIndex: kernel.functions.arrayIndex.handle,
    strings: {
      anyStrTypeIdx: layout.anyStrTypeIdx,
      nativeStrTypeIdx: layout.nativeStrTypeIdx,
      nativeStrDataTypeIdx: layout.nativeStrDataTypeIdx,
      flatten: flatten.flatten.handle,
    },
    longKey: numberToString
      ? {
          toNumber: values.functions.unboxNumber.handle,
          toString: numberToString.handle,
          equals: equality.equals.handle,
        }
      : { abort: typed.undecidedKey.handle },
    readElement: typed.readElement.handle,
    writeNumber: typed.writeNumber.handle,
    typedArrayPrototype: prototype("TypedArray"),
    readLength: contract("js.object.typed-array-read-length"),
    held: {
      length: contract("js.object.typed-array-held-length"),
      elements: contract("js.object.typed-array-held-elements"),
      read: contract("js.object.typed-array-held-read"),
    },
    dense: arrays?.dense.types,
    boxedNumberTypeIdx: values.types.boxedNumber.typeIndex,
    denseArrayTypeIdx: arrays?.dense.types.arrayTypeIdx,
  };
  for (const name of TYPED_ARRAY_CONTRACTS)
    if (buffers.contracts[name]) fill(buffers.contracts[name], TYPED_ARRAY_BODIES[name](typedOperands));
  fill(
    buffers.algorithms[bufferGetterId("TypedArray", "Symbol.toStringTag")],
    buildTypedArrayNameGetter(typedOperands),
  );
  fill(typed.readElement, buildElementReadDefinition(typedOperands));
  fill(typed.writeNumber, buildWriteNumberDefinition(typedOperands));
  const numberGet = buildTypedArrayGetDefinition(typedOperands);
  const bigIntArrays = buffers.bigints && bigIntArrayOperands(buffers, buffers.bigints, values, typedOperands);
  fill(typed.elementGet, bigIntArrays ? buildElementGetDefinition(bigIntArrays, numberGet) : numberGet);
  fill(
    typed.ownElements.descriptor,
    buildOwnElementDefinition({
      ...typedOperands,
      key: buffers.contracts["js.object.typed-array-key"]!.handle,
      elementGet: typed.elementGet.handle,
    }),
  );
  fill(typed.ownElements.count, buildOwnElementCountDefinition(operands));
  fill(
    typed.define,
    buildElementDefineDefinition({
      ...typedOperands,
      ...typedArrayAccessOperands(tx, typed, { buffers, storage, values }),
    }),
  );
  if (typed.integrity)
    fill(typed.integrity, buildElementIntegrityDefinition(typedOperands, kernel.functions.preventExtensions.handle));
  if (typed.chain) {
    tx.fillGlobal(typed.chain.linked, [{ op: "i32.const", value: 0 }]);
    fill(
      typed.chain.holder,
      buildElementHolderDefinition({
        ...typedOperands,
        kernel: d,
        key: buffers.contracts["js.object.typed-array-key"]!.handle,
        ownDescriptor: kernel.functions.ownDescriptor.handle,
      }),
    );
  }
  if (bigIntArrays) fill(buffers.contracts[CONVERTED_SET], buildConvertedElementSetDefinition(bigIntArrays));
  for (const abort of [typed.unconvertedWrite, typed.unmodelled, typed.undecidedKey])
    fill(abort, { locals: [], body: [{ op: "unreachable" }] });
  fill(
    typed.delete,
    withTypedArrayAccessOf(tx, { buffers, storage, values }, "js.object.delete", {
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: kernel.functions.deleteOwn.handle },
      ],
    }),
  );
}

/** (#10122) What the bodies on a shared memory read beyond the buffers'. */
const sharedMemoryOperands = ({ shared, bigints }: NativeRealmBuffers, { functions }: NativeValueReservations) => ({
  shared: realmSharedAccess(shared!),
  host: perSharedBytesFunction((name) => shared!.host[name].handle),
  unboxNumber: functions.unboxNumber.handle,
  lowBits: bigints?.read.handle,
});

function fillSharedMemory(
  { shared, contracts }: NativeRealmBuffers,
  operands: SharedMemoryOperands,
  fill: (handle: FunctionReservation, definition: Definition) => void,
): void {
  for (const [name, body] of Object.entries(SHARED_MEMORY_BODIES)) {
    const contract = contracts[name as keyof typeof SHARED_MEMORY_BODIES];
    if (contract) fill(contract, body(operands));
  }
  const { read, write, copy, byteLength, host } = shared!;
  fill(read, buildSharedReadDefinition(operands));
  fill(write, buildSharedWriteDefinition(operands));
  fill(copy, buildSharedCopyDefinition(operands));
  fill(byteLength, buildSharedByteLengthDefinition(operands));
  // The finished program calls its imports here (`connectSharedBytes`).
  for (const stub of Object.values(host)) fill(stub, { locals: [], body: [{ op: "unreachable" }] });
}

/** (#8653) What the BigInt elements' bodies read beyond the TypedArrays'. */
const bigIntArrayOperands = (
  buffers: NativeRealmBuffers,
  bigints: NativeBigIntReservations,
  { functions }: NativeValueReservations,
  typedArrays: RealmTypedArrayOperands,
): RealmBigIntArrayOperands => ({
  ...typedArrays,
  bigints: bigIntCarriers(bigints),
  lowBits: bigints.read.handle,
  unboxNumber: functions.unboxNumber.handle,
  numberSet: buffers.contracts["js.object.typed-array-set"]!.handle,
});

/** What the realm's entries read beside the buffers. */
interface TypedArrayAccessDependencies {
  readonly buffers: NativeRealmBuffers;
  readonly storage: NativeObjectStorageReservations;
  readonly values: NativeValueReservations;
}

const typedArrayAccessOperands = (
  tx: PhysicalModuleReservations,
  typed: TypedArrayFunctions,
  { buffers, storage, values: { functions } }: TypedArrayAccessDependencies,
): TypedArrayAccessOperands => ({
  ...elementKeyOf(buffers).elementKey!,
  ...realmBufferCarrier(buffers),
  elementGet: typed.elementGet.handle,
  elementSet: buffers.contracts["js.object.typed-array-set"]!.handle,
  isNumber: functions.isNumber.handle,
  unboxNumber: functions.unboxNumber.handle,
  ...(buffers.bigints && {
    bigints: {
      isBigInt: buffers.bigints.isBigInt.handle,
      convertedSet: buffers.contracts[CONVERTED_SET]!.handle,
    },
  }),
  unconvertedWrite: typed.unconvertedWrite.handle,
  unmodelled: typed.unmodelled.handle,
  integrity: typed.integrity?.handle,
  ...(typed.chain && {
    chain: {
      linked: tx.physicalIndex(typed.chain.linked),
      holder: typed.chain.holder.handle,
      ownElement: typed.ownElements.descriptor.handle,
      createNull: storage.createNull.handle,
    },
  }),
});

/**
 * (#7978) `definition`, the realm's body of the kernel entry `feature`, behind a TypedArray's arm where the realm holds
 * the TypedArrays and the entry is one they change ({@link TYPED_ARRAY_ACCESS}).
 */
export function withTypedArrayAccessOf(
  tx: PhysicalModuleReservations,
  { buffers, ...others }: Omit<TypedArrayAccessDependencies, "buffers"> & { readonly buffers?: NativeRealmBuffers },
  feature: OrdinaryObjectRuntimeFeature,
  definition: Definition & { readonly ordinaryHits?: number },
): Definition {
  const access = TYPED_ARRAY_ACCESS[feature];
  const typed = buffers?.typedArrays;
  if (!buffers || !typed || !access) return definition;
  return withTypedArrayAccess(
    typedArrayAccessOperands(tx, typed, { buffers, ...others }),
    access,
    { params: declaration(feature).params.length, indexed: takesIndex(feature) },
    definition,
  );
}

/** (#9247) What a link to the object in the local `prototype` records, where the realm asks for TypedArrays above it. */
export function typedArrayLinkOf(
  tx: PhysicalModuleReservations,
  buffers: NativeRealmBuffers | undefined,
  prototype: number,
): NeutralInstr[] {
  const chain = buffers?.typedArrays?.chain;
  return chain
    ? recordTypedArrayLink({ bufferTypeIdx: buffers.carrier.typeIndex }, tx.physicalIndex(chain.linked), prototype)
    : [];
}

/** (#8782) How the fast read tells an element key, where the realm holds the TypedArrays. */
export function elementKeyOf(buffers?: NativeRealmBuffers): Pick<BuiltinFunctionPrototypeOperands, "elementKey"> {
  if (!buffers?.typedArrays) return {};
  const key = buffers.contracts["js.object.typed-array-key"]!.handle;
  return { elementKey: { bufferTypeIdx: buffers.carrier.typeIndex, key } };
}
