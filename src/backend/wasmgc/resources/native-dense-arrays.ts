// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8536) The type of the realm's arrays and the functions that know where their elements lie (`dense-array-bodies.ts`).
 * They are reserved before the own-property find, which calls one of them, and filled once the kernel exists.
 */
import {
  buildDenseArrayAppend,
  buildDenseArrayExpose,
  buildDenseArrayFind,
  buildIndexFreeChain,
  type DenseArrayOperations,
  type DenseArrayTypes,
  denseArraySlots,
} from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import { buildFillArray } from "../../../runtime/wasmgc/values/filling-array-bodies.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import { firstSlot, reserveSlotCarrier } from "./native-slot-carriers.js";

export interface NativeDenseArrays {
  /** A subtype of the ordinary object, which every array but %Array.prototype% has. */
  readonly type: TypeReservation;
  readonly types: DenseArrayTypes;
  readonly find: FunctionReservation;
  readonly expose: FunctionReservation;
  readonly append: FunctionReservation;
  readonly fill: FunctionReservation;
  readonly indexFreeChain: FunctionReservation;
  readonly checkedKeys: GlobalReservation;
}

const EXTERNREF = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;

/** `elements` is the type of the sequence the elements lie in: the argument vector's, whose elements are externrefs. */
export function reserveNativeDenseArrays(
  tx: PhysicalModuleReservations,
  key: string,
  { object, propEntry }: Pick<NativeObjectLayoutReservations, "object" | "propEntry">,
  elements: TypeReservation,
): NativeDenseArrays {
  const slots = { elementsTypeIdx: elements.typeIndex, entryTypeIdx: propEntry.typeIndex };
  const type = reserveSlotCarrier(tx, `${key}:type`, "$RealmArray", object, denseArraySlots(slots));
  const anyObject = { kind: "ref", typeIdx: object.typeIndex } as const;
  const array = { kind: "ref", typeIdx: type.typeIndex } as const;
  const fn = (name: string, params: Parameters<typeof tx.reserveFunction>[2]["params"], results: typeof params = []) =>
    tx.reserveFunction(`${key}:${name}`, `${key}:${name}`, { params, results });
  return Object.freeze({
    type,
    types: Object.freeze({ arrayTypeIdx: type.typeIndex, ...slots, firstSlot: firstSlot(object) }),
    find: fn("find", [anyObject, EXTERNREF], [{ kind: "ref_null", typeIdx: propEntry.typeIndex }]),
    expose: fn("expose", [anyObject]),
    append: fn("append", [array, EXTERNREF]),
    fill: fn("fill", [array, I32, EXTERNREF], [I32]),
    indexFreeChain: fn("index-free-chain", [anyObject], [I32]),
    checkedKeys: tx.reserveGlobal(`${key}:checked-keys`, "__array_chain_checked_keys", I32, true),
  });
}

export const denseArrayOperations = ({
  types,
  append,
  fill,
  indexFreeChain,
}: NativeDenseArrays): DenseArrayOperations => ({
  ...types,
  append: append.handle,
  fill: fill.handle,
  indexFreeChain: indexFreeChain.handle,
});

export const nativeDenseArrayFunctions = (dense: NativeDenseArrays): readonly FunctionReservation[] => [
  dense.find,
  dense.expose,
  dense.append,
  dense.fill,
  dense.indexFreeChain,
];

export function fillNativeDenseArrays(
  tx: PhysicalModuleReservations,
  dense: NativeDenseArrays,
  d: ReturnType<typeof nativeBuiltinFunctionOperands>,
  { indexKey, arrayPrototype }: { readonly indexKey: FunctionReservation; readonly arrayPrototype: number },
): void {
  const { types } = dense;
  tx.fillGlobal(dense.checkedKeys, [{ op: "i32.const", value: -1 }]);
  tx.fillFunction(
    dense.find,
    buildDenseArrayFind({
      ...types,
      arrayIndex: d.arrayIndex,
      expose: dense.expose.handle,
      findOwn: d.findOrdinary,
    }),
  );
  tx.fillFunction(
    dense.expose,
    buildDenseArrayExpose({ ...types, indexKey: indexKey.handle, defineData: d.defineDataBody }),
  );
  tx.fillFunction(dense.append, buildDenseArrayAppend(types));
  tx.fillFunction(dense.fill, buildFillArray({ ...types, indexFreeChain: dense.indexFreeChain.handle }));
  tx.fillFunction(
    dense.indexFreeChain,
    buildIndexFreeChain({
      objectTypeIdx: d.objectTypeIdx,
      entryTypeIdx: d.entryTypeIdx,
      mapTypeIdx: d.mapTypeIdx,
      arrayPrototype,
      objectPrototype: d.objectPrototype,
      arrayIndex: d.arrayIndex,
      checked: tx.physicalIndex(dense.checkedKeys),
    }),
  );
}
