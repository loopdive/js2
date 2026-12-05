// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 A1) The arrays of a realm that holds the Array family: ArrayCreate (`js.object.create-array`) and the one
 * ArrayDefineOwnProperty every realm define of an array goes through (`realm-array-bodies.ts`). Both are reserved
 * before the descriptor pack, whose boundary defines call the latter, and filled once the kernel they read exists. A
 * realm that holds no Array family reserves neither, and its pack's defines are what they were.
 */
import type { FunctionReservation, PhysicalModuleReservations } from "../../../wasm/physical/module-reservations.js";
import type { Instr } from "../../../wasm/model/instructions.js";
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
import { buildStringIndexKeyDefinition } from "../../../runtime/wasmgc/values/string-index-key-body.js";

export interface NativeRealmArrays {
  readonly create: FunctionReservation;
  readonly define: FunctionReservation;
  readonly indexKey?: FunctionReservation;
}

const EXTERNREF = { kind: "externref" } as const;

export function reserveNativeRealmArrays(
  tx: PhysicalModuleReservations,
  key: string,
  needsIndexKey = false,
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
    ...(needsIndexKey
      ? {
          indexKey: tx.reserveFunction(key + ":arrays:index-key", key + ":array-index-key", {
            params: [{ kind: "i32" }],
            results: [EXTERNREF],
          }),
        }
      : {}),
  });
}

export const nativeRealmArrayInventory = (arrays: NativeRealmArrays): readonly FunctionReservation[] => [
  arrays.create,
  arrays.define,
  ...(arrays.indexKey ? [arrays.indexKey] : []),
];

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
  if (arrays.indexKey) {
    const { nativeStrTypeIdx, nativeStrDataTypeIdx } = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests)
      .strings.layout;
    tx.fillFunction(arrays.indexKey, buildStringIndexKeyDefinition(nativeStrTypeIdx, nativeStrDataTypeIdx));
  }
}

/** Realm intrinsics whose materialized property bag cannot answer a complete own-key walk. */
export function nativePartialOwnKeyReceivers(
  d: ReturnType<typeof nativeBuiltinFunctionOperands>,
  keys: "strings" | "all",
): Instr[][] {
  const hasUnheldNames = (id: string, held: readonly { readonly key: string }[], callable: boolean): boolean => {
    const catalog = NATIVE_REALM_CATALOG.intrinsics.find(
      (row) =>
        row.id === id || (NATIVE_REALM_CATALOG.bootstrap.includes(row.id) && row.callable?.implementation === id),
    );
    if (!catalog) throw new Error("native realm: unknown own-key receiver " + id);
    return catalog.properties.some(({ key }) =>
      key.kind === "string"
        ? !(callable && (key.value === "length" || key.value === "name")) && !held.some((row) => row.key === key.value)
        : keys === "all",
    );
  };
  const rootKeys = [
    ...d.rootProperties,
    ...d.entries
      .filter(({ behavior }) => behavior === "object-prototype-method")
      .map(({ id }) => ({ key: id.slice("%Object.prototype.".length, -1) })),
  ];
  return [
    ...(keys === "all" && hasUnheldNames(OBJECT_PROTOTYPE_ID, rootKeys, false)
      ? [[{ op: "global.get", index: d.objectPrototype }] satisfies Instr[]]
      : []),
    ...d.objects
      .filter((row) => (keys === "all" && row.identityOnly) || hasUnheldNames(row.id, row.properties, false))
      .map(({ global }): Instr[] => [{ op: "global.get", index: global }]),
    ...d.entries
      .filter(
        (row) => (keys === "all" && (row.identityOnly || row.fixed)) || hasUnheldNames(row.id, row.properties, true),
      )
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
  // Unmaterialized catalog properties are non-enumerable, so they cannot affect Object.keys.
  const enumerableOnly = contract === "js.object.own-enumerable-names";
  const partialReceivers = enumerableOnly ? [] : nativePartialOwnKeyReceivers(d, "strings");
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
