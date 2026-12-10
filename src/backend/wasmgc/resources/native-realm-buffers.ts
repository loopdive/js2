// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7932) The buffers of a realm that holds the buffer family (`ArrayBuffer`, `DataView`): the carrier both share, a
 * subtype of the ordinary object, the functions that serve the family's contracts and the prototypes' getters, which
 * the kernel's entries call (`NativeBuiltinFunctionDependencies.algorithms`). Reserved before the kernel, which
 * admits the subtype, and filled once the kernel they read exists. The bodies are `realm-buffer-bodies.ts`.
 */
import {
  BUFFER_ACCESSORS,
  BUFFER_CONSTRUCTORS,
  REALM_BRAND,
  bufferGetterId,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinTypeError } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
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
import type { ValType } from "../../../wasm/model/instructions.js";
import type {
  FunctionReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import { realmRangeError } from "./native-realm-arrays.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";

const EXT: ValType = { kind: "externref" };
const F64: ValType = { kind: "f64" };
const I32: ValType = { kind: "i32" };

/** The family's contracts, each with its body and signature (`ordinary-object-callables.ts` declares the same). */
const CONTRACTS = {
  "js.object.to-index": { params: [F64], results: [F64], body: buildToIndexDefinition },
  "js.object.create-array-buffer": { params: [F64], results: [EXT], body: buildArrayBufferCreateDefinition },
  "js.object.create-data-view": { params: [EXT, F64], results: [EXT], body: buildDataViewCreateDefinition },
  "js.object.data-view-length": { params: [EXT, F64], results: [], body: buildDataViewLengthDefinition },
  "js.object.data-view-get": { params: [EXT, F64, I32, I32], results: [F64], body: buildDataViewGetDefinition },
  "js.object.data-view-set": { params: [EXT, F64, F64, I32, I32], results: [], body: buildDataViewSetDefinition },
} as const;
export type NativeRealmBufferContract = keyof typeof CONTRACTS;
export const NATIVE_REALM_BUFFER_CONTRACTS = Object.keys(CONTRACTS) as NativeRealmBufferContract[];

/** Each prototype getter: its catalog id, the brand its receiver carries and the slot it answers. */
const GETTERS = BUFFER_CONSTRUCTORS.flatMap((owner) =>
  BUFFER_ACCESSORS[owner].map((slot) => ({
    id: bufferGetterId(owner, slot),
    name: `get-${owner}-${slot}`,
    brand: owner === "ArrayBuffer" ? REALM_BRAND.arrayBuffer : REALM_BRAND.dataView,
    slot,
  })),
);

export interface NativeRealmBuffers {
  readonly carrier: TypeReservation;
  readonly bytes: TypeReservation;
  readonly contracts: Readonly<Record<NativeRealmBufferContract, FunctionReservation>>;
  /** The getters' functions by catalog id: the kernel's `algorithms`. */
  readonly algorithms: Readonly<Record<string, FunctionReservation>>;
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
        NATIVE_REALM_BUFFER_CONTRACTS.map((name) => [
          name,
          reserve(name, CONTRACTS[name].params, CONTRACTS[name].results),
        ]),
      ) as Record<NativeRealmBufferContract, FunctionReservation>,
    ),
    algorithms: Object.freeze(Object.fromEntries(GETTERS.map(({ id, name }) => [id, reserve(name, [EXT], [EXT])]))),
  });
}

export const nativeRealmBufferInventory = (buffers: NativeRealmBuffers) => ({
  functions: [...Object.values(buffers.contracts), ...Object.values(buffers.algorithms)],
  types: [buffers.bytes, buffers.carrier],
});

export function fillNativeRealmBuffers(
  tx: PhysicalModuleReservations,
  buffers: NativeRealmBuffers,
  kernel: NativeBuiltinFunctionReservations,
): void {
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const prototype = (name: (typeof BUFFER_CONSTRUCTORS)[number]): number =>
    d.objects.find(({ id }) => id === `%${name}.prototype%`)!.global;
  const operands: RealmBufferOperands = {
    objectTypeIdx: d.objectTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    bufferTypeIdx: buffers.carrier.typeIndex,
    bytesTypeIdx: buffers.bytes.typeIndex,
    initializer: d.initializer,
    prototypes: { arrayBuffer: prototype("ArrayBuffer"), dataView: prototype("DataView") },
    boxNumber: d.boxNumber,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    throwRangeError: realmRangeError(d, kernel),
  };
  for (const name of NATIVE_REALM_BUFFER_CONTRACTS)
    tx.fillFunction(buffers.contracts[name], CONTRACTS[name].body(operands));
  for (const { id, brand, slot } of GETTERS)
    tx.fillFunction(buffers.algorithms[id]!, buildBufferGetterDefinition(operands, brand, slot));
}
