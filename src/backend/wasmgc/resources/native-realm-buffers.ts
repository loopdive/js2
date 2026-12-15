// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The buffers of a realm that holds the buffer family (`ArrayBuffer`, `DataView`, (#7978) the TypedArray
 * constructors): the carrier all share, a subtype of the ordinary object, the functions that serve the family's
 * contracts and the prototypes' getters, which the kernel's entries call (`NativeBuiltinFunctionDependencies.algorithms`),
 * and a TypedArray's integer-indexed [[Get]] and [[Set]], which `js.object.get` and `js.object.set` ask first
 * ({@link withTypedArrayElements}). Reserved before the kernel, which admits the subtype, and filled once the kernel
 * they read exists. The bodies are `realm-buffer-bodies.ts` and `realm-typed-array-bodies.ts`.
 */
import { irIntrinsicFuncRef } from "../../../ir/core/callable-bindings.js";
import { asVal, type IrType } from "../../../ir/core/types.js";
import { irOrdinaryObjectCallableDeclaration } from "../../../ir/runtime/ordinary-object-callables.js";
import {
  BUFFER_ACCESSORS,
  BUFFER_FAMILY_CONTRACTS,
  REALM_BRAND,
  TYPED_ARRAY_ELEMENTS,
  bufferGetterId,
  type BufferAccessorOwner,
  type BufferFamilyContract,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinTypeError, builtinUndefined } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  buildTypedArrayCreateDefinition,
  buildTypedArrayGetDefinition,
  buildTypedArrayIndexDefinition,
  buildTypedArrayLengthDefinition,
  buildTypedArraySetDefinition,
  buildTypedArrayViewDefinition,
} from "../../../runtime/wasmgc/values/realm-typed-array-bodies.js";
import type { NativeValueReservations } from "./native-values.js";
import {
  BUFFER_FIELD,
  buildArrayBufferCreateDefinition,
  buildBufferGetterDefinition,
  buildDataViewCreateDefinition,
  buildDataViewGetDefinition,
  buildDataViewLengthDefinition,
  buildDataViewSetDefinition,
  buildToIndexDefinition,
  type RealmBufferOperands,
} from "../../../runtime/wasmgc/values/realm-buffer-bodies.js";
import type { Instr, LocalDef, ValType } from "../../../wasm/model/instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { realmRangeError } from "./native-realm-arrays.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";

const EXT: ValType = { kind: "externref" };
const I32: ValType = { kind: "i32" };
const F64: ValType = { kind: "f64" };

/** The body of each of the family's contracts; its signature is the one the IR declares for it. */
const BODIES: Readonly<Record<BufferFamilyContract, typeof buildToIndexDefinition>> = {
  "js.object.to-index": buildToIndexDefinition,
  "js.object.create-array-buffer": buildArrayBufferCreateDefinition,
  "js.object.create-data-view": buildDataViewCreateDefinition,
  "js.object.data-view-length": buildDataViewLengthDefinition,
  "js.object.data-view-get": buildDataViewGetDefinition,
  "js.object.data-view-set": buildDataViewSetDefinition,
  "js.object.create-typed-array": buildTypedArrayCreateDefinition,
  "js.object.create-typed-array-view": buildTypedArrayViewDefinition,
  "js.object.typed-array-length": buildTypedArrayLengthDefinition,
  "js.object.typed-array-set": buildTypedArraySetDefinition,
};
const declared = (types: readonly IrType[]): ValType[] => types.map((type) => asVal(type)!);

/** Each prototype getter: its catalog id, the brand its receiver carries and the slot it answers. */
const OWNER_BRAND: Readonly<Record<BufferAccessorOwner, number>> = {
  ArrayBuffer: REALM_BRAND.arrayBuffer,
  DataView: REALM_BRAND.dataView,
  TypedArray: REALM_BRAND.typedArray,
};
const GETTERS = (Object.keys(BUFFER_ACCESSORS) as BufferAccessorOwner[]).flatMap((owner) =>
  BUFFER_ACCESSORS[owner].map((slot) => ({
    id: bufferGetterId(owner, slot),
    name: `get-${owner}-${slot}`,
    brand: OWNER_BRAND[owner],
    slot,
  })),
);

export interface NativeRealmBuffers {
  readonly carrier: TypeReservation;
  readonly bytes: TypeReservation;
  readonly contracts: Readonly<Record<BufferFamilyContract, FunctionReservation>>;
  /** The getters' functions by catalog id: the kernel's `algorithms`. */
  readonly algorithms: Readonly<Record<string, FunctionReservation>>;
  /** A TypedArray's index of a key `(receiver, key) -> f64` (-1: none) and its element read `(typedArray, f64) -> value`. */
  readonly elementIndex: FunctionReservation;
  readonly elementGet: FunctionReservation;
}

export function reserveNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  key: string,
  object: TypeReservation,
): NativeRealmBuffers {
  const shape = object.object;
  if (shape.kind !== "struct" || shape.final !== false || shape.fields.length !== BUFFER_FIELD.data)
    throw new Error("native realm buffers: the buffer carrier needs the extensible ordinary carrier");
  const bytes = tx.reserveType(key + ":buffers:bytes", {
    kind: "array",
    name: "$RealmBytes",
    element: { kind: "i8" },
    mutable: true,
  });
  const carrier = tx.reserveType(key + ":buffers:carrier", {
    kind: "struct",
    name: "$RealmBuffer",
    final: true,
    superTypeIdx: object.typeIndex,
    fields: [
      ...shape.fields,
      { name: "[[ArrayBufferData]]", type: { kind: "ref", typeIdx: bytes.typeIndex }, mutable: false },
      { name: "[[ViewedArrayBuffer]]", type: EXT, mutable: false },
      { name: "[[ByteOffset]]", type: I32, mutable: false },
      { name: "[[ByteLength]]", type: I32, mutable: true },
      { name: "[[TypedArrayName]]", type: I32, mutable: false },
    ],
  });
  const reserve = (name: string, params: readonly ValType[], results: readonly ValType[]) =>
    tx.reserveFunction(`${key}:buffers:${name}`, `__realm_buffer_${name}`, {
      params: [...params],
      results: [...results],
    });
  return Object.freeze({
    carrier,
    bytes,
    contracts: Object.freeze(
      Object.fromEntries(
        BUFFER_FAMILY_CONTRACTS.map((name) => {
          const { params, results } = irOrdinaryObjectCallableDeclaration(irIntrinsicFuncRef(name))!;
          return [name, reserve(name, declared(params), declared(results))];
        }),
      ) as Record<BufferFamilyContract, FunctionReservation>,
    ),
    algorithms: Object.freeze(Object.fromEntries(GETTERS.map(({ id, name }) => [id, reserve(name, [EXT], [EXT])]))),
    elementIndex: reserve("element-index", [EXT, EXT], [F64]),
    elementGet: reserve("element-get", [EXT, F64], [EXT]),
  });
}

export const nativeRealmBufferInventory = (buffers: NativeRealmBuffers) => ({
  functions: [
    ...Object.values(buffers.contracts),
    ...Object.values(buffers.algorithms),
    buffers.elementIndex,
    buffers.elementGet,
  ],
  types: [buffers.bytes, buffers.carrier],
});

export function fillNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  buffers: NativeRealmBuffers,
  kernel: NativeBuiltinFunctionReservations,
): void {
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const prototype = (name: string): number => d.objects.find(({ id }) => id === `%${name}.prototype%`)!.global;
  const operands: RealmBufferOperands = {
    objectTypeIdx: d.objectTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    bufferTypeIdx: buffers.carrier.typeIndex,
    bytesTypeIdx: buffers.bytes.typeIndex,
    initializer: d.initializer,
    prototypes: {
      arrayBuffer: prototype("ArrayBuffer"),
      dataView: prototype("DataView"),
      typedArrays: Object.fromEntries(
        TYPED_ARRAY_ELEMENTS.map((element) => [element, prototype(`${element}Array`)]),
      ) as RealmBufferOperands["prototypes"]["typedArrays"],
    },
    boxNumber: d.boxNumber,
    undefinedValue: builtinUndefined(d),
    arrayIndex: kernel.functions.arrayIndex.handle,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    throwRangeError: realmRangeError(d, kernel),
  };
  for (const name of BUFFER_FAMILY_CONTRACTS) tx.fillFunction(buffers.contracts[name], BODIES[name](operands));
  for (const { id, brand, slot } of GETTERS)
    tx.fillFunction(buffers.algorithms[id]!, buildBufferGetterDefinition(operands, brand, slot));
  tx.fillFunction(buffers.elementIndex, buildTypedArrayIndexDefinition(operands));
  tx.fillFunction(buffers.elementGet, buildTypedArrayGetDefinition(operands));
}

type Definition = { locals: LocalDef[]; body: Instr[] };
/**
 * (#7978) `definition`, a `js.object.get` (`access` "get", parameters `(object, key, receiver)`) or `js.object.set`
 * (`(object, key, value, receiver)`) body, behind a TypedArray's integer-indexed arm (§10.4.5.4-5): an array index
 * key of a realm TypedArray reads its element, `undefined` past its length, or writes a Number value to it and
 * answers true. A write of any other value is refused at run time: ToNumber of it can call the program, which the
 * kernel does not (the IR's own writes convert first).
 */
export function withTypedArrayElements(
  { buffers, values }: { readonly buffers?: NativeRealmBuffers; readonly values: NativeValueReservations },
  access: "get" | "set",
  definition: Definition,
): Definition {
  if (!buffers) return definition;
  const index = (access === "get" ? 3 : 4) + definition.locals.length;
  const get = (local: number): Instr => ({ op: "local.get", index: local });
  const value = 2;
  const arm: Instr[] =
    access === "get"
      ? [get(0), get(index), { op: "call", funcIdx: buffers.elementGet.handle }, { op: "return" }]
      : [
          get(value),
          { op: "call", funcIdx: values.functions.isNumber.handle },
          { op: "i32.eqz" },
          { op: "if", blockType: { kind: "empty" }, then: [{ op: "unreachable" }] },
          get(0),
          get(index),
          get(value),
          { op: "call", funcIdx: values.functions.unboxNumber.handle },
          { op: "call", funcIdx: buffers.contracts["js.object.typed-array-set"].handle },
          { op: "i32.const", value: 1 },
          { op: "return" },
        ];
  return {
    locals: [...definition.locals, { name: "elementIndex", type: F64 }],
    body: [
      get(0),
      get(1),
      { op: "call", funcIdx: buffers.elementIndex.handle },
      { op: "local.tee", index },
      { op: "f64.const", value: 0 },
      { op: "f64.ge" },
      { op: "if", blockType: { kind: "empty" }, then: arm },
      ...definition.body,
    ],
  };
}
