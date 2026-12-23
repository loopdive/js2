// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 A1) The arrays of a realm that holds the Array family: ArrayCreate (`js.object.create-array`) and the one
 * ArrayDefineOwnProperty every realm define of an array goes through (`realm-array-bodies.ts`). Both are reserved
 * before the descriptor pack, whose boundary defines call the latter, and filled once the kernel they read exists. A
 * realm that holds no Array family reserves neither, and its pack's defines are what they were.
 */
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import type { FuncHandle, TypeHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { NATIVE_ERROR_CONSTRUCTORS, OBJECT_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { OWN_KEY_LISTS, type OwnKeyListContract } from "../../../ir/runtime/contracts/manifest.js";
import { builtinTypeError, readBuiltinRealmGlobal } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  buildArrayCreateDefinition,
  buildArrayDefineDefinition,
  buildOwnKeyListDefinition,
  type RealmArrayOperands,
} from "../../../runtime/wasmgc/values/realm-array-bodies.js";
import type { PartialOwnKeyReceiver } from "../../../runtime/wasmgc/values/own-key-walk-bodies.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeValueReservations } from "./native-values.js";
import {
  denseArrayOperations,
  fillNativeDenseArrays,
  type NativeDenseArrays,
  nativeDenseArrayFunctions,
  reserveNativeDenseArrays,
} from "./native-dense-arrays.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import {
  buildNumberIndexKeyDefinition,
  buildStringIndexKeyDefinition,
  SMALL_INDEX_KEY_COUNT,
} from "../../../runtime/wasmgc/values/string-index-key-body.js";
import { buildNativeWtf16LiteralInitializer } from "../../../runtime/wasmgc/values/string-literal-bodies.js";

/**
 * The canonical index-key formatter and its cache of small keys, which array own-key lists and (#7350 B3c) a String
 * object's virtual index keys share. A realm reserves it once for whichever needs it.
 */
export interface NativeIndexKeys {
  readonly indexKey: FunctionReservation;
  /** (#8552) The key of an f64 index up to 2^53 - 1, where the program calls an index operation. */
  readonly numberKey?: FunctionReservation;
  readonly indexCache: { readonly type: TypeReservation; readonly global: GlobalReservation };
}

export interface NativeRealmArrays {
  readonly dense: NativeDenseArrays;
  readonly create: FunctionReservation;
  readonly define: FunctionReservation;
  /** The realm's shared {@link NativeIndexKeys} formatter, which the arrays borrow. */
  readonly indexKey: FunctionReservation;
}

const EXTERNREF = { kind: "externref" } as const;

export function reserveNativeRealmArrays(
  tx: PhysicalModuleReservations,
  key: string,
  { indexKey }: NativeIndexKeys,
  layouts: NativeObjectLayoutReservations,
  elements: TypeReservation,
): NativeRealmArrays {
  return Object.freeze({
    dense: reserveNativeDenseArrays(tx, key + ":arrays:dense", layouts, elements),
    create: tx.reserveFunction(key + ":arrays:create", key + ":array-create", {
      params: [{ kind: "f64" }],
      results: [EXTERNREF],
    }),
    define: tx.reserveFunction(key + ":arrays:define", key + ":array-define", {
      params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, { kind: "f64" }, { kind: "i32" }],
      results: [{ kind: "i32" }],
    }),
    indexKey,
  });
}

export function reserveNativeIndexKeys(
  tx: PhysicalModuleReservations,
  key: string,
  stringType: TypeHandle,
  takesNumbers: boolean,
): NativeIndexKeys {
  const indexKey = tx.reserveFunction(key + ":arrays:index-key", key + ":array-index-key", {
    params: [{ kind: "i32" }],
    results: [EXTERNREF],
  });
  const type = tx.reserveType(key + ":arrays:index-cache-type", {
    kind: "array",
    name: "ArrayIndexKeys",
    element: { kind: "ref", typeIdx: stringType },
    mutable: false,
  });
  const global = tx.reserveGlobal(
    key + ":arrays:index-cache",
    "__array_index_keys",
    { kind: "ref", typeIdx: type.typeIndex },
    false,
  );
  const numberKey = takesNumbers
    ? tx.reserveFunction(key + ":arrays:number-index-key", key + ":number-index-key", {
        params: [{ kind: "f64" }],
        results: [EXTERNREF],
      })
    : undefined;
  return Object.freeze({ indexKey, ...(numberKey && { numberKey }), indexCache: Object.freeze({ type, global }) });
}

export const nativeIndexKeyInventory = (keys: NativeIndexKeys) => ({
  functions: [keys.indexKey, ...(keys.numberKey ? [keys.numberKey] : [])],
  types: [keys.indexCache.type],
  globals: [keys.indexCache.global],
});

export const nativeRealmArrayInventory = (arrays: NativeRealmArrays): readonly FunctionReservation[] => [
  arrays.create,
  arrays.define,
  ...nativeDenseArrayFunctions(arrays.dense),
];

/** The realm's RangeError selector (`js.object.create-error`). */
const RANGE_ERROR = NATIVE_ERROR_CONSTRUCTORS.indexOf("RangeError");

/**
 * A thrown RangeError whose message is a realm literal. Where the realm holds the Error family it holds RangeError
 * with the family that throws it (`native-realm-requirements.ts`); elsewhere no code reads a thrown value.
 */
export const realmRangeError =
  (d: ReturnType<typeof nativeBuiltinFunctionOperands>, { errorCreate }: NativeBuiltinFunctionReservations) =>
  (message: string): NeutralInstr[] =>
    errorCreate
      ? [
          ...d.text(message),
          { op: "i32.const", value: RANGE_ERROR },
          { op: "call", funcIdx: errorCreate.handle },
          { op: "throw", tagIdx: d.exceptionTag },
        ]
      : builtinTypeError(d, d.text(message));

export function nativeArrayPrototypeGlobal(
  objects: ReturnType<typeof nativeBuiltinFunctionOperands>["objects"],
): number {
  const prototype = objects.find(({ id }) => id === "%Array.prototype%");
  if (!prototype) throw new Error("native realm arrays: the realm holds no %Array.prototype%");
  return prototype.global;
}

export function fillNativeRealmArrays(
  tx: PhysicalModuleReservations,
  arrays: NativeRealmArrays,
  dependencies: {
    readonly kernel: NativeBuiltinFunctionReservations;
    readonly values: NativeValueReservations;
    /** The descriptor pack's accessor ValidateAndApplyPropertyDescriptor. */
    readonly defineAccessorBody: FunctionReservation;
  },
): void {
  const { kernel, values } = dependencies;
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const arrayPrototype = nativeArrayPrototypeGlobal(d.objects);
  const { dense } = arrays;
  const operands: RealmArrayOperands = {
    dense: { ...dense.types, expose: dense.expose.handle, append: dense.append.handle },
    kernel: d,
    read: kernel.functions.get.handle,
    objectTypeIdx: d.objectTypeIdx,
    entryTypeIdx: d.entryTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    readPrototype: readBuiltinRealmGlobal(d, arrayPrototype),
    findOwn: d.findOrdinary,
    deleteOwn: kernel.functions.deleteOwn.handle,
    indexKey: arrays.indexKey.handle,
    arrayIndex: kernel.functions.arrayIndex.handle,
    defineDataBody: d.defineDataBody,
    defineAccessorBody: dependencies.defineAccessorBody.handle,
    boxNumber: d.boxNumber,
    unboxNumber: values.functions.unboxNumber.handle,
    isNumber: values.functions.isNumber.handle,
    anyValueTypeIdx: values.types.anyValue.typeIndex,
    anyStringTypeIdx: d.propertyStringType,
    lengthKey: d.lengthKey,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    throwRangeError: realmRangeError(d, kernel),
  };
  fillNativeDenseArrays(tx, dense, d, { indexKey: arrays.indexKey, arrayPrototype });
  tx.fillFunction(arrays.create, buildArrayCreateDefinition(operands));
  tx.fillFunction(arrays.define, buildArrayDefineDefinition(operands));
}

export function fillNativeIndexKeys(
  tx: PhysicalModuleReservations,
  { indexKey, numberKey, indexCache }: NativeIndexKeys,
  kernel: NativeBuiltinFunctionReservations,
): void {
  const { layout } = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  const keys = Array.from({ length: SMALL_INDEX_KEY_COUNT }, (_, index) =>
    buildNativeWtf16LiteralInitializer(layout, String(index)),
  );
  const arrayType = indexCache.type.typeIndex;
  tx.fillGlobal(indexCache.global, [
    ...keys.flat(),
    { op: "sequence.new_fixed", type: arrayType, length: keys.length },
  ]);
  tx.fillFunction(
    indexKey,
    buildStringIndexKeyDefinition(layout.nativeStrTypeIdx, layout.nativeStrDataTypeIdx, {
      arrayType,
      global: tx.physicalIndex(indexCache.global),
    }),
  );
  if (numberKey)
    tx.fillFunction(
      numberKey,
      buildNumberIndexKeyDefinition(layout.nativeStrTypeIdx, layout.nativeStrDataTypeIdx, indexKey.handle),
    );
}

/**
 * (#7739) The receivers among the held rows `ids` (`partialOwnNames` or `partialOwnKeys`), the realm root included,
 * each with its row's named abort.
 */
export function nativePartialOwnKeyReceivers(
  d: ReturnType<typeof nativeBuiltinFunctionOperands>,
  kernel: NativeBuiltinFunctionReservations,
  ids: readonly string[],
): PartialOwnKeyReceiver[] {
  const abort = (id: string): FuncHandle => {
    const row = kernel.unmodelled?.rows.find((candidate) => candidate.id === id);
    if (!row) throw new Error("native realm arrays: partial own-key receiver lacks its named abort " + id);
    return row.abort.handle;
  };
  return [
    { id: OBJECT_PROTOTYPE_ID, receiver: [{ op: "global.get", index: d.objectPrototype }] as NeutralInstr[] },
    ...d.objects.map(({ id, global }) => ({ id, receiver: [{ op: "global.get", index: global }] as NeutralInstr[] })),
    ...d.entries.map(({ id, singleton }) => ({
      id,
      receiver: [{ op: "global.get", index: singleton }, { op: "value.from_object" }] as NeutralInstr[],
    })),
  ]
    .filter(({ id }) => ids.includes(id))
    .map(({ id, receiver }) => ({ receiver, abort: abort(id) }));
}

type Requests = NativeBuiltinFunctionReservations["requests"];
/**
 * The held receivers whose own keys of an own-key list's kind (`OWN_KEY_LISTS`) the realm does not hold all of.
 * Omitted catalog keys are non-enumerable: an enumerable list refuses none.
 */
const OWN_KEY_LIST_PARTIALS: Readonly<Record<OwnKeyListContract, (requests: Requests) => readonly string[]>> = {
  "js.object.own-names": (requests) => requests.partialOwnNames,
  "js.object.own-enumerable-names": () => [],
  "js.object.own-symbols": (requests) => requests.partialOwnKeys,
  "js.object.own-keys": (requests) => requests.partialOwnKeys,
};

/**
 * The body of an own-key list `contract` (`OWN_KEY_LISTS`), whose keys are of the kind its row names. Materialize keys
 * only for receivers with a complete own key table.
 */
export function nativeRealmOwnKeyListDefinition(
  tx: PhysicalModuleReservations,
  kernel: NativeBuiltinFunctionReservations,
  arrays: NativeRealmArrays | undefined,
  contract: OwnKeyListContract,
): ReturnType<typeof buildOwnKeyListDefinition> {
  if (!arrays) throw new Error("native realm arrays: an own-key list requires the realm's arrays");
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  return buildOwnKeyListDefinition({
    ...d,
    partialReceivers: nativePartialOwnKeyReceivers(d, kernel, OWN_KEY_LIST_PARTIALS[contract](kernel.requests)),
    ownKeys: kernel.functions.ownKeys.handle,
    ownDescriptor: kernel.functions.ownDescriptor.handle,
    keys: OWN_KEY_LISTS[contract].keys,
    createArray: arrays.create.handle,
    arrays: denseArrayOperations(arrays.dense),
    anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
  });
}
