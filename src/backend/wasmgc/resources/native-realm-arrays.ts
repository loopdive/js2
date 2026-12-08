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
import type { Instr, TypeHandle } from "../../../wasm/model/instructions.js";
import {
  NATIVE_ERROR_CONSTRUCTORS,
  NATIVE_REALM_CATALOG,
  OBJECT_PROTOTYPE_ID,
} from "../../../runtime/contracts/native-realm-catalog.js";
import type { OwnKeyListContract } from "../../../ir/runtime/contracts/manifest.js";
import { builtinTypeError } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  buildArrayCreateDefinition,
  buildArrayDefineDefinition,
  buildOwnPropertyNamesDefinition,
  type RealmArrayOperands,
} from "../../../runtime/wasmgc/values/realm-array-bodies.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeValueReservations } from "./native-values.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import {
  buildStringIndexKeyDefinition,
  SMALL_INDEX_KEY_COUNT,
} from "../../../runtime/wasmgc/values/string-index-key-body.js";
import { buildNativeWtf16LiteralInitializer } from "../../../runtime/wasmgc/values/string-literal-bodies.js";

interface ArrayIndexKeyReservations {
  readonly indexKey: FunctionReservation;
  readonly indexCache: { readonly type: TypeReservation; readonly global: GlobalReservation };
}

export interface NativeRealmArrays extends ArrayIndexKeyReservations {
  readonly create: FunctionReservation;
  readonly define: FunctionReservation;
}

const EXTERNREF = { kind: "externref" } as const;

export function reserveNativeRealmArrays(
  tx: PhysicalModuleReservations,
  key: string,
  indexKeyStringType: TypeHandle,
): NativeRealmArrays {
  return Object.freeze({
    create: tx.reserveFunction(key + ":arrays:create", key + ":array-create", {
      params: [{ kind: "f64" }],
      results: [EXTERNREF],
    }),
    define: tx.reserveFunction(key + ":arrays:define", key + ":array-define", {
      params: [EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, EXTERNREF, { kind: "f64" }, { kind: "i32" }],
      results: [{ kind: "i32" }],
    }),
    ...reserveArrayIndexKeys(tx, key, indexKeyStringType),
  });
}

function reserveArrayIndexKeys(
  tx: PhysicalModuleReservations,
  key: string,
  stringType: TypeHandle,
): ArrayIndexKeyReservations {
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
  return { indexKey, indexCache: Object.freeze({ type, global }) };
}

export const nativeRealmArrayInventory = (arrays: NativeRealmArrays) => ({
  functions: [arrays.create, arrays.define, arrays.indexKey],
  types: [arrays.indexCache.type],
  globals: [arrays.indexCache.global],
});

/** The realm's RangeError selector (`js.object.create-error`). */
const RANGE_ERROR = NATIVE_ERROR_CONSTRUCTORS.indexOf("RangeError");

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
  const prototype = d.objects.find(({ id }) => id === "%Array.prototype%");
  if (!prototype) throw new Error("native realm arrays: the realm holds no %Array.prototype%");
  const errorCreate = kernel.errorCreate;
  const operands: RealmArrayOperands = {
    objectTypeIdx: d.objectTypeIdx,
    entryTypeIdx: d.entryTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    prototype: prototype.global,
    initializer: d.initializer,
    createWithPrototype: d.createWithPrototype,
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
    lengthKey: d.lengthKey,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    // Where the realm holds the Error family it holds RangeError with Array (`native-realm-requirements.ts`); elsewhere
    // no code reads a thrown value.
    throwRangeError: (message): Instr[] =>
      errorCreate
        ? [
            ...d.text(message),
            { op: "i32.const", value: RANGE_ERROR },
            { op: "call", funcIdx: errorCreate.handle },
            { op: "throw", tagIdx: d.exceptionTag },
          ]
        : builtinTypeError(d, d.text(message)),
  };
  tx.fillFunction(arrays.create, buildArrayCreateDefinition(operands));
  tx.fillFunction(arrays.define, buildArrayDefineDefinition(operands));
  const { layout } = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  const { indexCache } = arrays;
  const keys = Array.from({ length: SMALL_INDEX_KEY_COUNT }, (_, index) =>
    buildNativeWtf16LiteralInitializer(layout, String(index)),
  );
  const arrayType = indexCache.type.typeIndex;
  tx.fillGlobal(indexCache.global, [
    ...keys.flat(),
    { op: "array.new_fixed", typeIdx: arrayType, length: keys.length },
  ]);
  tx.fillFunction(
    arrays.indexKey,
    buildStringIndexKeyDefinition(layout.nativeStrTypeIdx, layout.nativeStrDataTypeIdx, {
      arrayType,
      global: tx.physicalIndex(indexCache.global),
    }),
  );
}

/**
 * Realm intrinsics whose materialized property bag cannot answer a complete own-key walk over string and symbol keys
 * (the Object integrity operations). Complete own-name queries use the request-time `partialOwnNames` rows instead.
 */
export function nativePartialOwnKeyReceivers(d: ReturnType<typeof nativeBuiltinFunctionOperands>): Instr[][] {
  const hasUnheldKeys = (
    id: string,
    held: readonly { readonly key: string | number }[],
    callable: boolean,
  ): boolean => {
    const catalog = NATIVE_REALM_CATALOG.intrinsics.find(
      (row) =>
        row.id === id || (NATIVE_REALM_CATALOG.bootstrap.includes(row.id) && row.callable?.implementation === id),
    );
    if (!catalog) throw new Error("native realm: unknown own-key receiver " + id);
    return catalog.properties.some(
      ({ key }) =>
        key.kind !== "string" ||
        (!(callable && (key.value === "length" || key.value === "name")) && !held.some((row) => row.key === key.value)),
    );
  };
  const rootKeys = [
    ...d.rootProperties,
    ...d.entries
      .filter(({ behavior }) => behavior === "object-prototype-method")
      .map(({ id }) => ({ key: id.slice("%Object.prototype.".length, -1) })),
  ];
  return [
    ...(hasUnheldKeys(OBJECT_PROTOTYPE_ID, rootKeys, false)
      ? [[{ op: "global.get", index: d.objectPrototype }] satisfies Instr[]]
      : []),
    ...d.objects
      .filter((row) => row.identityOnly || hasUnheldKeys(row.id, row.properties, false))
      .map(({ global }): Instr[] => [{ op: "global.get", index: global }]),
    ...d.entries
      .filter((row) => row.identityOnly || row.fixed || hasUnheldKeys(row.id, row.properties, true))
      .map(({ singleton }): Instr[] => [{ op: "global.get", index: singleton }, { op: "extern.convert_any" }]),
  ];
}

/**
 * The body of an own-key list `contract` (`OWN_KEY_LIST_STATICS`): every own string key, or (#7710) the enumerable
 * ones alone. Materialize names only for receivers with a complete own string-key table.
 */
export function nativeRealmOwnPropertyNamesDefinition(
  tx: PhysicalModuleReservations,
  kernel: NativeBuiltinFunctionReservations,
  arrays: NativeRealmArrays | undefined,
  contract: OwnKeyListContract,
): ReturnType<typeof buildOwnPropertyNamesDefinition> {
  if (!arrays?.indexKey) throw new Error("native realm arrays: own property names requires the index formatter");
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  // Omitted catalog keys are non-enumerable. Only a complete own-name query needs these refusals.
  const enumerableOnly = contract === "js.object.own-enumerable-names";
  const partial = new Set(enumerableOnly ? [] : kernel.requests.partialOwnNames);
  const partialReceivers = [
    ...d.objects
      .filter(({ id }) => partial.has(id))
      .map(({ global, unmodelledAbort }) => ({
        receiver: [{ op: "global.get", index: global }] as Instr[],
        abort: unmodelledAbort,
      })),
    ...d.entries
      .filter(({ id }) => partial.has(id))
      .map(({ singleton, unmodelledAbort }) => ({
        receiver: [{ op: "global.get", index: singleton }, { op: "extern.convert_any" }] as Instr[],
        abort: unmodelledAbort,
      })),
  ].map(({ receiver, abort }) => {
    if (abort === undefined) throw new Error("native realm arrays: partial own names receiver lacks its named abort");
    return { receiver, abort };
  });
  return buildOwnPropertyNamesDefinition({
    ...d,
    partialReceivers,
    ownKeys: kernel.functions.ownKeys.handle,
    ownDescriptor: kernel.functions.ownDescriptor.handle,
    enumerableOnly,
    createArray: arrays.create.handle,
    defineArray: arrays.define.handle,
    indexKey: arrays.indexKey.handle,
    anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
  });
}
