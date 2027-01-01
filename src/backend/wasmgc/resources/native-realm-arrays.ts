// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7354 A1) The arrays of a realm that holds the Array family: ArrayCreate (`js.object.create-array`) and the one
 * ArrayDefineOwnProperty every realm define of an array goes through (`realm-array-bodies.ts`). Both are reserved
 * before the descriptor pack, whose boundary defines call the latter, and filled once the kernel they read exists. A
 * realm that holds no Array family reserves neither, and its pack's defines are what they were.
 */
import { perArrayLiteral, type ArrayLiteralContract } from "../../../shared/contracts/array-literals.js";
import { argumentVectorElement, argumentVectorLength } from "../../../runtime/wasmgc/values/argument-vector-bodies.js";
import { buildBackwardArrayScan } from "../../../runtime/wasmgc/values/backward-array-scan-body.js";
import { denseArrayFieldIndex, nullable } from "../../../runtime/wasmgc/values/dense-array-bodies.js";
import type { BuiltinFunctionPrototypeOperands } from "../../../runtime/wasmgc/values/builtin-function-prototype-bodies.js";
import {
  buildDenseElement,
  buildDenseElements,
  buildDenseLength,
  buildDenseNumber,
  buildDenseUnit,
  buildFieldRead,
  buildFieldTailRead,
  buildPop,
  buildPush,
  buildShift,
  buildUnshift,
} from "../../../runtime/wasmgc/values/one-step-access-bodies.js";
import {
  buildForInKeysDefinition,
  type NamedOwnKeyReceiver,
  type PartialOwnKeyReceiver,
} from "../../../runtime/wasmgc/values/own-key-walk-bodies.js";
import { countTruthyEntries, joinedKeyGuard } from "../../../runtime/wasmgc/values/plain-for-in-keys.js";
import { ownIntegerSum } from "../../../runtime/wasmgc/values/own-integer-sum.js";
import { buildPlainOwnAssign } from "../../../runtime/wasmgc/values/plain-own-assign.js";
import { buildPlainOwnCopy } from "../../../runtime/wasmgc/values/plain-own-copy.js";
import {
  buildPlainOwnElements,
  buildPlainOwnList,
  type OwnElements,
} from "../../../runtime/wasmgc/values/plain-own-lists.js";
import type { SourceObjectDefinition } from "../../../runtime/wasmgc/values/source-object-bodies.js";
import { scopeScanGuardParameters } from "../../../shared/contracts/scope-scan-guard.js";
import type {
  NativeSourceObjectOperation,
  NativeSourceObjectOwnHelper,
  NativeSourceObjectRow as Row,
} from "./native-source-objects.js";
import type {
  FunctionReservation,
  GlobalReservation,
  PhysicalModuleReservations,
  TypeReservation,
} from "../../../wasm/physical/module-reservations.js";
import {
  buildBuiltInKeysDefinition,
  buildBuiltInsDefinition,
} from "../../../runtime/wasmgc/values/frozen-built-ins-body.js";
import type { FuncHandle, GlobalHandle, TypeHandle, ValType } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import { GLOBAL_OBJECT_ID, OBJECT_PROTOTYPE_ID } from "../../../runtime/contracts/native-realm-catalog.js";
import { realmErrorThrow } from "./native-realm-error-throw.js";
import { OWN_KEY_LISTS, STRING_KEY_LISTS, type OwnKeyListContract } from "../../../ir/runtime/contracts/manifest.js";
import {
  builtinTypeError,
  builtinUndefined,
  readBuiltinRealmGlobal,
} from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  buildArrayCreateDefinition,
  buildArrayLiteralDefinition,
  buildArrayDefineDefinition,
  buildOwnKeyListDefinition,
  type RealmArrayOperands,
} from "../../../runtime/wasmgc/values/realm-array-bodies.js";
import type { RealmCopySlots } from "../../../wasm/model/module-records.js";
import {
  heldPrototype,
  nativeBuiltinFunctionOperands,
  rowsWithoutAttributes,
  unstoredNames,
  type NativeBuiltinFunctionReservations,
} from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import type { NativeValueReservations } from "./native-values.js";
import {
  denseArrayOperations,
  fillNativeDenseArrays,
  type NativeDenseArrays,
  nativeDenseArrayFunctions,
  reserveNativeDenseArrays,
} from "./native-dense-arrays.js";
import { nativeBuiltinFunctionRequestDependencies, stringLayout } from "./native-builtin-function-requests.js";
import { APPEND_RANGE_PARAMETERS, buildAppendRange } from "../../../runtime/wasmgc/values/dense-array-append-range.js";
import {
  buildNumberIndexKeyDefinition,
  buildStringIndexKeyDefinition,
  KEPT_INDEX_TEXTS,
  KEPT_INDEX_TEXT_COUNT,
} from "../../../runtime/wasmgc/values/string-index-key-body.js";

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

/** What the reads of an array need: the type every array but %Array.prototype% has, and its field of `length`'s entry. */
export interface ArrayReadSlots {
  readonly type: number;
  readonly lengthEntry: number;
  readonly create?: number;
  readonly prototype?: number;
  /** The general Set, where the program has one. */
  readonly set?: number;
}
export function arrayReadSlots(
  tx: PhysicalModuleReservations,
  { dense, create }: NativeRealmArrays,
  objects: readonly { readonly id: string; readonly global: GlobalReservation }[],
  set: number | undefined,
): ArrayReadSlots {
  const prototype = objects.find(({ id }) => id === "%Array.prototype%");
  return {
    type: dense.type.typeIndex,
    lengthEntry: denseArrayFieldIndex(dense.types, "lengthEntry"),
    create: tx.physicalIndex(create),
    ...(prototype && { prototype: tx.physicalIndex(prototype.global) }),
    ...(set !== undefined && { set }),
  };
}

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
    element: { kind: "ref_null", typeIdx: stringType },
    mutable: true,
  });
  const global = tx.reserveGlobal(
    key + ":arrays:index-cache",
    KEPT_INDEX_TEXTS.keys,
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

export function fillNativeRealmArrays(
  tx: PhysicalModuleReservations,
  arrays: NativeRealmArrays,
  dependencies: {
    readonly kernel: NativeBuiltinFunctionReservations;
    readonly values: NativeValueReservations;
    /** The descriptor pack's accessor ValidateAndApplyPropertyDescriptor. */
    readonly defineAccessorBody: FunctionReservation;
    readonly isCallable: FuncHandle;
  },
): void {
  const { kernel, values } = dependencies;
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const arrayPrototype = heldPrototype(d.objects, "%Array.prototype%");
  const { dense } = arrays;
  const operands: RealmArrayOperands = {
    dense: { ...dense.types, expose: dense.expose.handle, append: dense.append.handle },
    kernel: d,
    read: kernel.functions.get.handle,
    isCallable: dependencies.isCallable,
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
    throwRangeError: realmErrorThrow("RangeError")(d, kernel),
  };
  fillNativeDenseArrays(tx, dense, d, { indexKey: arrays.indexKey, arrayPrototype });
  tx.fillFunction(arrays.create, buildArrayCreateDefinition(operands));
  tx.fillFunction(arrays.define, buildArrayDefineDefinition(operands));
}

export function fillNativeIndexKeys(
  tx: PhysicalModuleReservations,
  { indexKey, numberKey, indexCache }: NativeIndexKeys,
  kernel: NativeBuiltinFunctionReservations,
  wholeRuntime: boolean,
): void {
  const { layout, literals } = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  // A shared image must keep the same formatter body across consumers with different literals.
  const digits = new Map<number, GlobalHandle>();
  for (const literal of wholeRuntime ? [] : literals) {
    if (literal.kind === "global" && /^[0-9]$/.test(literal.text))
      digits.set(Number(literal.text), tx.physicalIndex(literal.global));
  }
  const arrayType = indexCache.type.typeIndex;
  tx.fillGlobal(indexCache.global, [
    { op: "i32.const", value: KEPT_INDEX_TEXT_COUNT },
    { op: "sequence.new_default", type: arrayType },
  ]);
  tx.fillFunction(
    indexKey,
    buildStringIndexKeyDefinition(layout, { arrayType, global: tx.physicalIndex(indexCache.global), digits }),
  );
  if (numberKey) tx.fillFunction(numberKey, buildNumberIndexKeyDefinition(layout, indexKey.handle));
}

/** The realm's held receivers, the realm root included, each with its row's named abort where the realm has one. */
function heldReceivers(d: ReturnType<typeof nativeBuiltinFunctionOperands>, kernel: NativeBuiltinFunctionReservations) {
  const abort = (id: string) => kernel.unmodelled?.rows.find((candidate) => candidate.id === id)?.abort.handle;
  return [
    { id: OBJECT_PROTOTYPE_ID, receiver: [{ op: "global.get", index: d.objectPrototype }] as NeutralInstr[] },
    ...d.objects.map(({ id, global }) => ({ id, receiver: [{ op: "global.get", index: global }] as NeutralInstr[] })),
    ...d.entries.map(({ id, singleton }) => ({
      id,
      receiver: [{ op: "global.get", index: singleton }, { op: "value.from_object" }] as NeutralInstr[],
    })),
  ].map(({ id, receiver }) => ({ id, receiver, abort: abort(id) }));
}

/** (#7739) The receivers among the held rows `ids` (`partialOwnNames` or `partialOwnKeys`), each with its named abort. */
function nativePartialOwnKeyReceivers(
  d: ReturnType<typeof nativeBuiltinFunctionOperands>,
  kernel: NativeBuiltinFunctionReservations,
  ids: readonly string[],
): PartialOwnKeyReceiver[] {
  return heldReceivers(d, kernel)
    .filter(({ id }) => ids.includes(id))
    .map(({ id, receiver, abort }) => {
      if (abort === undefined)
        throw new Error("native realm arrays: partial own-key receiver lacks its named abort " + id);
      return { receiver, abort };
    });
}

/** (#9787) The receivers whose names `Object.getOwnPropertyNames` completes with those the realm leaves out. */
const namedOwnKeyReceivers = (
  d: ReturnType<typeof nativeBuiltinFunctionOperands>,
  kernel: NativeBuiltinFunctionReservations,
): NamedOwnKeyReceiver[] => {
  const names = new Map(unstoredNames(kernel.requests).map((row) => [row.id, row.names]));
  return heldReceivers(d, kernel).flatMap(({ id, receiver }) => {
    const unstored = names.get(id)?.map((name) => d.text(name));
    return unstored ? [{ receiver, unstored }] : [];
  });
};

type Requests = NativeBuiltinFunctionReservations["requests"];
type PartialReceiverRow = OwnKeyListContract | "js.object.set-integrity" | "js.object.test-integrity";
/**
 * The rows that refuse a partial receiver, their parameter 0, before they walk its own keys, each with the held
 * receivers whose own keys of the row's kind (`OWN_KEY_LISTS`) it needs and the realm does not hold all of. Omitted
 * catalog keys are non-enumerable: an enumerable list refuses none.
 */
const PARTIAL_RECEIVER_ROWS: Readonly<Record<PartialReceiverRow, (requests: Requests) => readonly string[]>> = {
  "js.object.own-names": (requests) => requests.partialOwnNames,
  "js.object.own-enumerable-names": () => [],
  "js.object.own-symbols": (requests) => requests.partialOwnKeys,
  "js.object.own-keys": (requests) => requests.partialOwnKeys,
  // (#9249) A key the realm leaves out has a named stop at every access (`js.object.unheld`), a write past a frozen
  // object too, so only a row whose stored keys do not carry their attributes is refused.
  "js.object.set-integrity": ({ requirements, partialOwnKeys }) => {
    const refused = new Set(rowsWithoutAttributes(requirements).map(({ id }) => id));
    return partialOwnKeys.filter((id) => refused.has(id));
  },
  "js.object.test-integrity": (requests) => requests.partialOwnKeys,
};
/**
 * The receivers of {@link PARTIAL_RECEIVER_ROWS} that the row serves all the same where they are its own realm's: (#9394,
 * #9787) the key table knows the global object's keys, and `unstoredNames` the names an object lacks.
 */
const COMPLETED_RECEIVERS: Partial<Record<PartialReceiverRow, (requests: Requests) => readonly string[]>> = {
  "js.object.own-names": (requests) => unstoredNames(requests).map(({ id }) => id),
  "js.object.own-keys": () => [GLOBAL_OBJECT_ID],
  "js.object.set-integrity": () => [GLOBAL_OBJECT_ID],
};
/** The partial receivers the row `feature` of {@link PARTIAL_RECEIVER_ROWS} refuses in its own realm. */
export const nativeRowPartialReceivers = (
  d: ReturnType<typeof nativeBuiltinFunctionOperands>,
  kernel: NativeBuiltinFunctionReservations,
  feature: PartialReceiverRow,
): PartialOwnKeyReceiver[] => {
  const completed = COMPLETED_RECEIVERS[feature]?.(kernel.requests) ?? [];
  const ids = PARTIAL_RECEIVER_ROWS[feature](kernel.requests).filter((id) => !completed.includes(id));
  return nativePartialOwnKeyReceivers(d, kernel, ids);
};
const refusesPartialReceivers = (feature: string): feature is PartialReceiverRow => feature in PARTIAL_RECEIVER_ROWS;

export { STRING_KEY_LISTS };
/** (#9011) Whether the operation `feature` lists the string keys of an object. */
const listsStringKeys = (feature: string): boolean => STRING_KEY_LISTS.includes(feature);

/**
 * (#8781) The receivers each of `rows` that refuses a partial receiver must refuse where they are another realm's: its
 * own, and for a list of more than the enumerable keys the front end's, and the global object where the list has the
 * names: each realm answers those from its own key table (#9011, `buildOwnKeyListDefinition`), which no other realm's
 * version reads (`COMPLETED_RECEIVERS` likewise). None of them is enumerable. A receiver without a row of its own has no `abort`.
 */
export function nativePartialReceiverRefusals(
  tx: PhysicalModuleReservations,
  kernel: NativeBuiltinFunctionReservations,
  rows: readonly { readonly feature: string; readonly token: FunctionReservation }[],
): RealmCopySlots["refusals"] {
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const held = heldReceivers(d, kernel);
  return rows.flatMap(({ feature, token }) => {
    if (!refusesPartialReceivers(feature)) return [];
    const list = feature in OWN_KEY_LISTS ? (feature as OwnKeyListContract) : undefined;
    const listed = list !== undefined && OWN_KEY_LISTS[list].keys !== "enumerable-strings";
    const ids = [
      ...PARTIAL_RECEIVER_ROWS[feature](kernel.requests),
      ...(COMPLETED_RECEIVERS[feature]?.(kernel.requests) ?? []),
      ...(listed && listsStringKeys(feature) ? [GLOBAL_OBJECT_ID] : []),
    ];
    const receivers = held.flatMap(({ id, receiver, abort }) =>
      ids.includes(id) ? [{ receiver, ...(abort !== undefined && { abort }) }] : [],
    );
    return receivers.length > 0 ? [{ handle: token.handle, receivers }] : [];
  });
}

/** The arrays of the realm, which `list` is one of. */
const arraysFor = (list: string, arrays: NativeRealmArrays | undefined): NativeRealmArrays => {
  if (!arrays) throw new Error(`native realm arrays: ${list} requires the realm's arrays`);
  return arrays;
};

/**
 * The body of an own-key list `contract` (`OWN_KEY_LISTS`), whose keys are of the kind its row names. Materialize keys
 * only for receivers with a complete own key table.
 */
function nativeRealmOwnKeyListDefinition(
  tx: PhysicalModuleReservations,
  kernel: NativeBuiltinFunctionReservations,
  arrays: NativeRealmArrays | undefined,
  contract: OwnKeyListContract,
): ReturnType<typeof buildOwnKeyListDefinition> {
  const { create, dense } = arraysFor("an own-key list", arrays);
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  return buildOwnKeyListDefinition({
    ...d,
    partialReceivers: nativeRowPartialReceivers(d, kernel, contract),
    namedReceivers: contract === "js.object.own-names" ? namedOwnKeyReceivers(d, kernel) : [],
    ownKeys: kernel.functions.ownKeys.handle,
    ownDescriptor: kernel.functions.ownDescriptor.handle,
    keys: OWN_KEY_LISTS[contract].keys,
    createArray: create.handle,
    arrays: denseArrayOperations(dense),
    anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
  });
}

const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** What an operation answers where it does not apply, and the type of its answers. */
interface ArrayMiss {
  readonly type: ValType;
  readonly miss: NeutralInstr | "undefined";
}
const NULL_MISS: ArrayMiss = { type: EXTERNREF, miss: { op: "value.null" } };
const missed = ({ miss }: ArrayMiss, operands: () => BuiltinFunctionPrototypeOperands): SourceObjectDefinition => ({
  locals: [],
  body: miss === "undefined" ? builtinUndefined(operands()) : [miss],
});

/** An operation on a dense array, as a row or a helper: a program without arrays has none that it applies to. */
const arrayOperation = (
  params: readonly ValType[],
  build: (
    dense: NativeDenseArrays,
    operands: () => BuiltinFunctionPrototypeOperands,
    values: NativeValueReservations,
    strings: () => ReturnType<typeof stringLayout>,
  ) => SourceObjectDefinition,
  miss = NULL_MISS,
): NativeSourceObjectOperation => ({
  signature: { params, results: [miss.type] },
  body: ({ kernel, arrays, values }, tx) => {
    const operands = () => nativeBuiltinFunctionOperands(tx, kernel);
    return arrays ? build(arrays.dense, operands, values, () => stringLayout(tx, kernel)) : missed(miss, operands);
  },
});
const ELEMENT_FIELD_READ = arrayOperation([EXTERNREF, EXTERNREF], (_, operands) => buildFieldRead(operands()));

export const ARRAY_ACCESS_ROWS: Record<
  | ArrayLiteralContract
  | "js.object.try-array-push-one"
  | "js.object.try-array-pop"
  | "js.object.try-array-shift"
  | "js.object.try-array-unshift-one"
  | "js.object.try-append-range"
  | "js.object.dense-elements"
  | "js.object.dense-length"
  | "js.object.dense-unit"
  | "js.object.dense-number"
  | "js.object.dense-element"
  | "js.object.try-array-tail-read"
  | "js.object.try-array-backward-mask-scan"
  | "js.object.try-scope-scan-guard"
  | "js.object.try-element-field-read",
  Row
> = {
  ...perArrayLiteral<Row>((name, length) => ({
    signature: { params: Array.from({ length }, () => EXTERNREF), results: [EXTERNREF] },
    body: ({ kernel, arrays }, tx) => {
      const d = nativeBuiltinFunctionOperands(tx, kernel);
      return buildArrayLiteralDefinition(
        {
          ...d,
          dense: arraysFor(name, arrays).dense.types,
          readPrototype: readBuiltinRealmGlobal(d, heldPrototype(d.objects, "%Array.prototype%")),
        },
        length,
      );
    },
  })),
  "js.object.try-array-push-one": arrayOperation([EXTERNREF, EXTERNREF], (dense) =>
    buildPush(denseArrayOperations(dense)),
  ),
  "js.object.try-array-pop": arrayOperation([EXTERNREF], ({ types }) => buildPop(types)),
  "js.object.try-array-unshift-one": arrayOperation([EXTERNREF, EXTERNREF], (dense) =>
    buildUnshift(denseArrayOperations(dense)),
  ),
  "js.object.try-array-shift": arrayOperation([EXTERNREF], ({ types }) => buildShift(types)),
  "js.object.try-append-range": arrayOperation(APPEND_RANGE_PARAMETERS, ({ types }) => buildAppendRange(types), {
    type: I32,
    miss: { op: "i32.const", value: 0 },
  }),
  "js.object.dense-elements": arrayOperation([EXTERNREF], ({ types }) => buildDenseElements(types)),
  "js.object.dense-length": arrayOperation([EXTERNREF], ({ types }) => buildDenseLength(types), {
    type: I32,
    miss: { op: "i32.const", value: -1 },
  }),
  "js.object.dense-unit": arrayOperation(
    [EXTERNREF, I32],
    ({ types }, _, _values, strings) => buildDenseUnit(types, strings()),
    { type: I32, miss: { op: "i32.const", value: -2 } },
  ),
  "js.object.dense-number": arrayOperation(
    [EXTERNREF, I32],
    ({ types }, _, values) => buildDenseNumber(types, values.types.boxedNumber.typeIndex),
    { type: F64, miss: { op: "f64.const", value: Number.NaN } },
  ),
  "js.object.dense-element": arrayOperation(
    [EXTERNREF, I32],
    ({ types }, operands) => buildDenseElement(types, builtinUndefined(operands())),
    { type: EXTERNREF, miss: "undefined" },
  ),
  "js.object.try-array-tail-read": arrayOperation([EXTERNREF, EXTERNREF], ({ types }, operands) =>
    buildFieldTailRead(operands(), types),
  ),
  "js.object.try-array-backward-mask-scan": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, I32, EXTERNREF], results: [EXTERNREF] },
    own: [{ name: "backward-scan-field", ...ELEMENT_FIELD_READ, servedAs: "js.object.try-element-field-read" }],
    body: ({ kernel, arrays }, tx, _records, [fieldRead]) =>
      arrays && fieldRead !== undefined
        ? buildBackwardArrayScan(nativeBuiltinFunctionOperands(tx, kernel), arrays.dense.types, fieldRead)
        : missed(NULL_MISS, () => nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.try-scope-scan-guard": {
    signature: { params: scopeScanGuardParameters<ValType>(EXTERNREF, I32), results: [I32] },
    body: () => ({ locals: [], body: [{ op: "i32.const", value: 0 }] }),
  },
  "js.object.try-element-field-read": ELEMENT_FIELD_READ,
};

/** (#7574, #7710) The row of an own-key list `contract`, a fresh realm array of the object's keys. */
const ownKeyListRow = (contract: OwnKeyListContract): Row => ({
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  body: ({ kernel, arrays }, tx) => nativeRealmOwnKeyListDefinition(tx, kernel, arrays, contract),
});

/** (#9315) An operation that answers a new array over the built-ins as the realm stores them. */
const builtInListRow = (
  params: readonly ValType[],
  build: (d: Parameters<typeof buildBuiltInsDefinition>[0]) => SourceObjectDefinition,
): Row => ({
  signature: { params, results: [EXTERNREF] },
  body: ({ kernel, arrays }, tx) => {
    const { create, dense } = arraysFor("a list over the built-ins", arrays);
    return build({
      ...nativeBuiltinFunctionOperands(tx, kernel),
      createArray: create.handle,
      freshArray: denseArrayOperations(dense),
    });
  },
});

/**
 * (#9968, #10006, #10078) The keys, the values or the entries of a plain object in a sequence (`plain-own-lists.ts`).
 * The compact records answer their keys and values in it (`compact-record-lists.ts`).
 */
const ownElements = (listed: OwnElements): NativeSourceObjectOwnHelper => ({
  name: `own-elements:${listed}`,
  signature: ({ arrays }) => ({
    params: [{ kind: "anyref" }],
    results: [nullable(arraysFor("a list of own properties", arrays).dense.types.elementsTypeIdx)],
  }),
  body: ({ kernel, arrays }, tx) => {
    const { create, dense } = arraysFor("a list of own properties", arrays);
    const operands = nativeBuiltinFunctionOperands(tx, kernel);
    return buildPlainOwnElements({ ...operands, createArray: create.handle, dense: dense.types }, listed);
  },
});
export const OWN_ELEMENTS: Readonly<Record<OwnElements, NativeSourceObjectOwnHelper>> = {
  keys: ownElements("keys"),
  values: ownElements("values"),
  entries: ownElements("entries"),
};

/** The array over these elements. Where there are none, the row answers what the own-key list `general` does, or null. */
const ownPropertyListRow = (elements: NativeSourceObjectOwnHelper, general?: OwnKeyListContract): Row => ({
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  own: [elements],
  body: ({ kernel, arrays }, tx, _records, [listed]) => {
    const { create, dense } = arraysFor("a list of own properties", arrays);
    const otherwise = general && nativeRealmOwnKeyListDefinition(tx, kernel, arrays, general);
    return buildPlainOwnList({ createArray: create.handle, dense: dense.types }, listed!, otherwise);
  },
});

export const KEY_LIST_ROWS: Record<
  | "js.object.own-names"
  | "js.object.own-enumerable-names"
  | "js.object.own-symbols"
  | "js.object.own-keys"
  | "js.object.try-own-values"
  | "js.object.try-own-entries"
  | "js.object.try-copy-own"
  | "js.object.try-assign-own"
  | "js.object.built-ins"
  | "js.object.built-in-keys"
  | "js.object.for-in-keys"
  | "js.object.try-sum-integers"
  | "js.object.try-count-truthy"
  | "js.object.try-joined-keys"
  | "js.object.try-joined-key-length"
  | "js.object.key-list-length"
  | "js.object.key-list-get",
  Row
> = {
  "js.object.own-names": ownKeyListRow("js.object.own-names"),
  "js.object.own-enumerable-names": ownPropertyListRow(OWN_ELEMENTS.keys, "js.object.own-enumerable-names"),
  "js.object.own-symbols": ownKeyListRow("js.object.own-symbols"),
  "js.object.own-keys": ownKeyListRow("js.object.own-keys"),
  "js.object.try-own-values": ownPropertyListRow(OWN_ELEMENTS.values),
  "js.object.try-own-entries": ownPropertyListRow(OWN_ELEMENTS.entries),
  "js.object.try-copy-own": {
    signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => buildPlainOwnCopy(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.try-assign-own": {
    signature: { params: [EXTERNREF, EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => buildPlainOwnAssign(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.built-ins": builtInListRow([], buildBuiltInsDefinition),
  "js.object.built-in-keys": builtInListRow([EXTERNREF], buildBuiltInKeysDefinition),
  "js.object.for-in-keys": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      buildForInKeysDefinition({
        ...nativeBuiltinFunctionOperands(tx, kernel),
        ownKeys: kernel.functions.ownKeys.handle,
        ownDescriptor: kernel.functions.ownDescriptor.handle,
        anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
      }),
  },
  "js.object.try-joined-keys": {
    signature: { params: [EXTERNREF, EXTERNREF, I32], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      joinedKeyGuard(
        nativeBuiltinFunctionOperands(tx, kernel),
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
      ),
  },
  "js.object.try-joined-key-length": {
    signature: { params: [EXTERNREF, I32], results: [I32] },
    body: ({ kernel, toBoolean }, tx) =>
      countTruthyEntries(
        nativeBuiltinFunctionOperands(tx, kernel),
        toBoolean?.handle,
        nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
      ),
  },
  "js.object.try-sum-integers": {
    signature: { params: [EXTERNREF], results: [F64] },
    body: ({ kernel }, tx) => ownIntegerSum(nativeBuiltinFunctionOperands(tx, kernel)),
  },
  "js.object.try-count-truthy": {
    signature: { params: [EXTERNREF], results: [I32] },
    body: ({ kernel, toBoolean }, tx) =>
      countTruthyEntries(nativeBuiltinFunctionOperands(tx, kernel), toBoolean?.handle),
  },
  "js.object.key-list-length": {
    signature: { params: [EXTERNREF], results: [I32] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: argumentVectorLength(nativeBuiltinFunctionOperands(tx, kernel), [{ op: "local.get", index: 0 }]),
    }),
  },
  "js.object.key-list-get": {
    signature: { params: [EXTERNREF, I32], results: [EXTERNREF] },
    body: ({ kernel }, tx) => ({
      locals: [],
      body: argumentVectorElement(
        nativeBuiltinFunctionOperands(tx, kernel),
        [{ op: "local.get", index: 0 }],
        [{ op: "local.get", index: 1 }],
      ),
    }),
  },
};
