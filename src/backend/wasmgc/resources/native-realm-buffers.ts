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
import { REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  BUFFER_ACCESSORS,
  BUFFER_CONTRACTS,
  SHARED_BUFFER_CONTRACTS,
  TYPED_ARRAY_CONTRACTS,
  UINT8_ARRAY_TEXT_CONTRACTS,
  BIGINT_ARRAY_CONTRACTS,
  realmArrayElements,
  bufferGetterId,
  type BufferAccessorOwner,
  type BufferContract,
  type BufferFamilyContract,
  type SharedBufferContract,
  type TypedArrayContract,
} from "../../../runtime/contracts/realm-buffer-family.js";
import { builtinTypeError, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  buildBufferSliceLength,
  buildBufferSliceCopy,
  buildByteBufferCreateDefinition,
  buildArrayBufferDetachDefinition,
  buildBufferGetterDefinition,
  buildDataViewCreateDefinition,
  buildDataViewGetDefinition,
  buildDataViewLengthDefinition,
  buildDataViewSetDefinition,
  buildToIndexDefinition,
  packedElementSizes,
  type Definition,
  type RealmBufferOperands,
} from "../../../runtime/wasmgc/values/realm-buffer-bodies.js";
import {
  buildConvertedElementSetDefinition,
  buildElementGetDefinition,
  type RealmBigIntArrayOperands,
} from "../../../runtime/wasmgc/values/realm-bigint-array-bodies.js";
import {
  withTypedArrayAccess,
  type TypedArrayAccess,
} from "../../../runtime/wasmgc/values/realm-typed-array-access.js";
import {
  buildTypedArrayBufferDefinition,
  buildTypedArrayByteOffsetDefinition,
  buildTypedArrayCountDefinition,
  buildTypedArrayCreateDefinition,
  buildTypedArrayElementDefinition,
  buildTypedArrayGetDefinition,
  buildTypedArrayLengthDefinition,
  buildTypedArrayOutOfBoundsDefinition,
  buildTypedArraySetDefinition,
  buildTypedArrayTagDefinition,
  buildTypedArrayNameGetter,
  buildTypedArrayViewDefinition,
  type RealmTypedArrayOperands,
} from "../../../runtime/wasmgc/values/realm-typed-array-bodies.js";
import {
  buildTypedArrayKeyDefinition,
  type TypedArrayKeyOperands,
} from "../../../runtime/wasmgc/values/realm-typed-array-keys.js";
import {
  buildUint8ArrayDecodeDefinition,
  buildUint8ArrayDecodedLengthDefinition,
} from "../../../runtime/wasmgc/values/realm-uint8-array-decode.js";
import { buildUint8ArrayEncodeDefinition } from "../../../runtime/wasmgc/values/realm-uint8-array-encode.js";
import type { LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { NativeBigIntReservations } from "./native-bigint.js";
import { realmErrorThrow } from "./native-realm-error-throw.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeStringFlattenReservations } from "./native-string-flatten.js";
import type { NativeValueReservations } from "./native-values.js";
import { firstSlot, reserveSlotCarrier } from "./native-slot-carriers.js";

const EXT: ValType = { kind: "externref" };
const I32: ValType = { kind: "i32" };
const F64: ValType = { kind: "f64" };

/** The body of each of the buffers' contracts; its signature is the one the IR declares for it. */
const BUFFER_BODIES: Readonly<
  Record<BufferContract | SharedBufferContract, (d: RealmBufferOperands) => ReturnType<typeof buildToIndexDefinition>>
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
};
type TypedArrayOperands = RealmTypedArrayOperands & TypedArrayKeyOperands;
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
  "js.object.typed-array-out-of-bounds": buildTypedArrayOutOfBoundsDefinition,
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
const gettersOf = (owners: readonly BufferAccessorOwner[]) =>
  owners.flatMap((owner) =>
    BUFFER_ACCESSORS[owner].map((slot) => ({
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
  "js.object.set": "set",
  "js.object.has": "has",
  "js.object.has-resolved": "has",
  "js.object.has-own": "has",
  "js.object.own-descriptor": "element-unmodelled",
  "js.object.reflect-array-length": "element-unmodelled",
  "js.object.descriptor-define": "element-unmodelled",
  "js.object.descriptors-define": "object-unmodelled",
  "js.object.own-names": "object-unmodelled",
  "js.object.own-keys": "object-unmodelled",
  "js.object.own-enumerable-names": "object-unmodelled",
  "js.object.for-in-keys": "object-unmodelled",
  "js.object.set-integrity": "object-unmodelled",
  "js.object.test-integrity": "object-unmodelled",
  "js.object.create-with-prototype": "object-unmodelled",
  "js.object.set-prototype-link": "prototype-unmodelled",
  "js.object.delete": "delete",
};

/** (#7978) The TypedArrays' own functions beside their contracts: an element read, [[Delete]] and the named aborts. */
interface TypedArrayFunctions {
  readonly elementGet: FunctionReservation;
  readonly delete: FunctionReservation;
  readonly unconvertedWrite: FunctionReservation;
  readonly unmodelled: FunctionReservation;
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
}

export function reserveNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
  {
    typedArrays: holdsTypedArrays,
    uint8ArrayText,
    sharedBuffers,
    bigints,
  }: {
    readonly typedArrays: boolean;
    readonly uint8ArrayText: boolean;
    readonly sharedBuffers: boolean;
    readonly bigints?: NativeBigIntReservations;
  },
): NativeRealmBuffers {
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
    ...(sharedBuffers ? SHARED_BUFFER_CONTRACTS : []),
    ...(bigints ? BIGINT_ARRAY_CONTRACTS : []),
  ];
  const owners: BufferAccessorOwner[] = [
    "ArrayBuffer",
    "DataView",
    ...(holdsTypedArrays ? ["TypedArray" as const] : []),
    ...(sharedBuffers ? ["SharedArrayBuffer" as const] : []),
  ];
  const abort = (name: string) => reserve(name, [], []);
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
      Object.fromEntries(gettersOf(owners).map(({ id, name }) => [id, reserve(name, [EXT], [EXT])])),
    ),
    ...(holdsTypedArrays && {
      typedArrays: Object.freeze({
        elementGet: reserve("typed-array-element-get", [EXT, F64], [EXT]),
        delete: reserve("typed-array-delete", [EXT, EXT], [I32]),
        unconvertedWrite: abort("typed-array-element-write-of-an-unconverted-value"),
        unmodelled: abort("typed-array-internal-method-the-realm-does-not-model"),
        undecidedKey: abort("typed-array-numeric-key-of-more-than-15-digits"),
      }),
    }),
    ...(bigints && { bigints }),
  });
}

const [CONVERTED_SET] = BIGINT_ARRAY_CONTRACTS;
const elementSizesOf = ({ bigints }: NativeRealmBuffers): number =>
  packedElementSizes(realmArrayElements(bigints !== undefined));

export const nativeRealmBufferInventory = (buffers: NativeRealmBuffers) => ({
  functions: [
    ...Object.values(buffers.contracts),
    ...Object.values(buffers.algorithms),
    ...Object.values(buffers.typedArrays ?? {}),
  ],
  types: [buffers.bytes, buffers.carrier],
});

/** What the TypedArrays' bodies read beyond the kernel: the realm's strings and Number carrier. */
export interface TypedArrayDependencies {
  readonly flatten: NativeStringFlattenReservations;
  readonly values: NativeValueReservations;
}

export function fillNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  buffers: NativeRealmBuffers,
  kernel: NativeBuiltinFunctionReservations,
  { flatten, values }: TypedArrayDependencies,
): void {
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const heldPrototype = (name: string) => d.objects.find(({ id }) => id === `%${name}.prototype%`)?.global;
  const prototype = (name: string): number => heldPrototype(name)!;
  const operands: RealmBufferOperands = {
    objectTypeIdx: d.objectTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    bufferTypeIdx: buffers.carrier.typeIndex,
    firstSlot: d.firstSlot,
    bytesTypeIdx: buffers.bytes.typeIndex,
    elementSizes: elementSizesOf(buffers),
    initializer: d.initializer,
    prototypes: {
      arrayBuffer: prototype("ArrayBuffer"),
      dataView: prototype("DataView"),
      sharedArrayBuffer: heldPrototype("SharedArrayBuffer"),
    },
    boxNumber: d.boxNumber,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    throwRangeError: realmErrorThrow("RangeError")(d, kernel),
  };
  const fill = (handle: FunctionReservation | undefined, definition: { locals: LocalDef[]; body: NeutralInstr[] }) =>
    tx.fillFunction(handle!, definition);
  for (const name of [...BUFFER_CONTRACTS, ...SHARED_BUFFER_CONTRACTS])
    if (buffers.contracts[name]) fill(buffers.contracts[name], BUFFER_BODIES[name](operands));
  for (const { id, brand, slot } of gettersOf(["ArrayBuffer", "DataView", "TypedArray", "SharedArrayBuffer"]))
    if (slot !== "Symbol.toStringTag" && buffers.algorithms[id])
      fill(buffers.algorithms[id], buildBufferGetterDefinition(operands, brand, slot));
  const typed = buffers.typedArrays;
  if (!typed) return;
  const layout = flatten.stringPack.layout;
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
    undecidedKey: typed.undecidedKey.handle,
  };
  for (const name of TYPED_ARRAY_CONTRACTS)
    if (buffers.contracts[name]) fill(buffers.contracts[name], TYPED_ARRAY_BODIES[name](typedOperands));
  fill(
    buffers.algorithms[bufferGetterId("TypedArray", "Symbol.toStringTag")],
    buildTypedArrayNameGetter(typedOperands),
  );
  const numberGet = buildTypedArrayGetDefinition(typedOperands);
  const bigints = buffers.bigints && bigIntArrayOperands(buffers, buffers.bigints, values, typedOperands);
  fill(typed.elementGet, bigints ? buildElementGetDefinition(bigints, numberGet) : numberGet);
  if (bigints) fill(buffers.contracts[CONVERTED_SET], buildConvertedElementSetDefinition(bigints));
  for (const abort of [typed.unconvertedWrite, typed.unmodelled, typed.undecidedKey])
    fill(abort, { locals: [], body: [{ op: "unreachable" }] });
  fill(
    typed.delete,
    withTypedArrayAccessOf({ buffers, values }, "js.object.delete", {
      locals: [],
      body: [
        { op: "local.get", index: 0 },
        { op: "local.get", index: 1 },
        { op: "call", funcIdx: kernel.functions.deleteOwn.handle },
      ],
    }),
  );
}

/** (#8653) What the BigInt elements' bodies read beyond the TypedArrays'. */
const bigIntArrayOperands = (
  buffers: NativeRealmBuffers,
  { type, limbs, wide, read }: NativeBigIntReservations,
  { functions }: NativeValueReservations,
  typedArrays: RealmTypedArrayOperands,
): RealmBigIntArrayOperands => ({
  ...typedArrays,
  bigints: { narrow: type.typeIndex, limbs: limbs.typeIndex, wide: wide.typeIndex },
  lowBits: read.handle,
  unboxNumber: functions.unboxNumber.handle,
  numberSet: buffers.contracts["js.object.typed-array-set"]!.handle,
});

/**
 * (#7978) `definition`, the realm's body of the kernel entry `feature`, behind a TypedArray's arm where the realm holds
 * the TypedArrays and the entry is one they change ({@link TYPED_ARRAY_ACCESS}).
 */
export function withTypedArrayAccessOf(
  { buffers, values }: { readonly buffers?: NativeRealmBuffers; readonly values: NativeValueReservations },
  feature: OrdinaryObjectRuntimeFeature,
  definition: Definition & { readonly ordinaryHits?: number },
): Definition {
  const access = TYPED_ARRAY_ACCESS[feature];
  const typed = buffers?.typedArrays;
  if (!typed || !access) return definition;
  return withTypedArrayAccess(
    {
      ...elementKeyOf(buffers).elementKey!,
      firstSlot: buffers.firstSlot,
      elementSizes: elementSizesOf(buffers),
      elementGet: typed.elementGet.handle,
      elementSet: buffers.contracts["js.object.typed-array-set"]!.handle,
      isNumber: values.functions.isNumber.handle,
      unboxNumber: values.functions.unboxNumber.handle,
      ...(buffers.bigints && {
        bigints: {
          isBigInt: buffers.bigints.isBigInt.handle,
          convertedSet: buffers.contracts[CONVERTED_SET]!.handle,
        },
      }),
      unconvertedWrite: typed.unconvertedWrite.handle,
      unmodelled: typed.unmodelled.handle,
    },
    access,
    declaration(feature).params.length,
    definition,
  );
}

/** (#8782) How the fast read tells an element key, where the realm holds the TypedArrays. */
export function elementKeyOf(buffers?: NativeRealmBuffers): Pick<BuiltinFunctionPrototypeOperands, "elementKey"> {
  if (!buffers?.typedArrays) return {};
  const key = buffers.contracts["js.object.typed-array-key"]!.handle;
  return { elementKey: { bufferTypeIdx: buffers.carrier.typeIndex, key } };
}
