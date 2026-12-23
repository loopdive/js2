// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { buildArrayTail } from "../../../runtime/wasmgc/values/array-tail-read-body.js";
import { buildForInKeysDefinition } from "../../../runtime/wasmgc/values/own-key-walk-bodies.js";
import { argumentVectorElement, argumentVectorLength } from "../../../runtime/wasmgc/values/argument-vector-bodies.js";
import type { NativeSourceObjectRow as Row } from "./native-source-objects.js";
import type { SourceObjectDefinition } from "../../../runtime/wasmgc/values/source-object-bodies.js";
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
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { FuncHandle, Instr, TypeHandle } from "../../../wasm/model/instructions.js";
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
import type { NativeValueReservations } from "./native-values.js";
import { nativeBuiltinFunctionRequestDependencies } from "./native-builtin-function-requests.js";
import {
  buildStringIndexKeyDefinition,
  SMALL_INDEX_KEY_COUNT,
  CACHED_INDEX_KEY_LIMIT,
} from "../../../runtime/wasmgc/values/string-index-key-body.js";
import {
  buildNativeWtf16LiteralInitializer,
  selectNativeStringLiteral,
} from "../../../runtime/wasmgc/values/string-literal-bodies.js";
import { nativeStringLiteralReservationInventory, requireNativeStringLiteral } from "./native-string-literals.js";

import {
  NATIVE_OBJECT_INITIAL_CAPACITY,
  nativeStringLiteralHash,
} from "../../../shared/contracts/ordinary-record-layout.js";

/**
 * The canonical index-key formatter and its cache of small keys, which array own-key lists and (#7350 B3c) a String
 * object's virtual index keys share. A realm reserves it once for whichever needs it.
 */
export interface NativeIndexKeys {
  readonly indexKey: FunctionReservation;
  readonly indexCache: { readonly type: TypeReservation; readonly global: GlobalReservation };
  readonly lazyIndexCache: { readonly type: TypeReservation; readonly global: GlobalReservation };
}

export interface NativeRealmArrays {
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
    indexKey,
  });
}

export function reserveNativeIndexKeys(
  tx: PhysicalModuleReservations,
  key: string,
  stringType: TypeHandle,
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
  const lazyType = tx.reserveType(key + ":arrays:lazy-index-cache-type", {
    kind: "array",
    name: "LazyArrayIndexKeys",
    element: { kind: "ref_null", typeIdx: stringType },
    mutable: true,
  });
  const lazyGlobal = tx.reserveGlobal(
    key + ":arrays:lazy-index-cache",
    "__lazy_array_index_keys",
    { kind: "ref", typeIdx: lazyType.typeIndex },
    false,
  );
  return Object.freeze({
    indexKey,
    indexCache: Object.freeze({ type, global }),
    lazyIndexCache: Object.freeze({ type: lazyType, global: lazyGlobal }),
  });
}

export const nativeIndexKeyInventory = (keys: NativeIndexKeys) => ({
  functions: [keys.indexKey],
  types: [keys.indexCache.type, keys.lazyIndexCache.type],
  globals: [keys.indexCache.global, keys.lazyIndexCache.global],
});

export const nativeRealmArrayInventory = (arrays: NativeRealmArrays): readonly FunctionReservation[] => [
  arrays.create,
  arrays.define,
];

/** The realm's RangeError selector (`js.object.create-error`). */
const RANGE_ERROR = NATIVE_ERROR_CONSTRUCTORS.indexOf("RangeError");

/**
 * A thrown RangeError whose message is a realm literal. Where the realm holds the Error family it holds RangeError
 * with the family that throws it (`native-realm-requirements.ts`); elsewhere no code reads a thrown value.
 */
export const realmRangeError =
  (d: ReturnType<typeof nativeBuiltinFunctionOperands>, { errorCreate }: NativeBuiltinFunctionReservations) =>
  (message: string): Instr[] =>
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
  const operands: RealmArrayOperands = {
    kernel: d,
    read: kernel.functions.get.handle,
    objectTypeIdx: d.objectTypeIdx,
    entryTypeIdx: d.entryTypeIdx,
    mapTypeIdx: d.mapTypeIdx,
    boxedBooleanTypeIdx: values.types.boxedBoolean.typeIndex,
    readPrototype: readBuiltinRealmGlobal(d, nativeArrayPrototypeGlobal(d.objects)),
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
    anyStringTypeIdx: d.propertyStringType,
    lengthKey: d.lengthKey,
    throwTypeError: (message) => builtinTypeError(d, d.text(message)),
    throwRangeError: realmRangeError(d, kernel),
  };
  // The canonical ordinary factory returns a private, empty initial table.
  // Only install the entry directly when the same literal is a typed hashed key.
  const strings = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  const length = requireNativeStringLiteral(tx, strings, "length");
  const typeIdx = length.kind === "global" && length.global.object.type;
  const make = length.kind === "global" && length.global.object.init.at(-1);
  const freshLength =
    length.kind === "global" &&
    !length.global.object.mutable &&
    typeIdx &&
    typeIdx.kind === "ref" &&
    make &&
    make.op === "struct.new" &&
    make.typeIdx === strings.layout.hashedStrTypeIdx
      ? {
          global: tx.physicalIndex(length.global),
          slot: nativeStringLiteralHash(length.text) & (NATIVE_OBJECT_INITIAL_CAPACITY - 1),
        }
      : undefined;
  tx.fillFunction(arrays.create, buildArrayCreateDefinition(operands, freshLength));
  tx.fillFunction(arrays.define, buildArrayDefineDefinition(operands));
}

export function fillNativeIndexKeys(
  tx: PhysicalModuleReservations,
  { indexKey, indexCache, lazyIndexCache }: NativeIndexKeys,
  kernel: NativeBuiltinFunctionReservations,
): void {
  const strings = nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings;
  const { layout } = strings;
  const { globals } = nativeStringLiteralReservationInventory(tx, strings);
  // Only private leaf literals of this owner can have the identical WTF-16
  // initializer. Their shared slot hint is rechecked against each live table.
  const literals = new Map(globals.map(({ cacheKey, global }) => [cacheKey, global]));
  const cacheIndex = tx.physicalIndex(indexCache.global);
  const keys = Array.from({ length: SMALL_INDEX_KEY_COUNT }, (_, index): NeutralInstr[] => {
    const text = String(index);
    const literal = literals.get(selectNativeStringLiteral(false, false, text).key);
    if (!literal || literal.object.mutable) return buildNativeWtf16LiteralInitializer(layout, text);
    const global = tx.physicalIndex(literal);
    return global < cacheIndex
      ? [{ op: "global.get", index: global }]
      : buildNativeWtf16LiteralInitializer(layout, text);
  });
  const arrayType = indexCache.type.typeIndex;
  tx.fillGlobal(indexCache.global, [
    ...keys.flat(),
    { op: "sequence.new_fixed", type: arrayType, length: keys.length },
  ]);
  const lazyType = lazyIndexCache.type.typeIndex;
  tx.fillGlobal(lazyIndexCache.global, [
    { op: "i32.const", value: CACHED_INDEX_KEY_LIMIT },
    { op: "array.new_default", typeIdx: lazyType },
  ]);
  tx.fillFunction(
    indexKey,
    buildStringIndexKeyDefinition(layout.nativeStrTypeIdx, layout.nativeStrDataTypeIdx, {
      arrayType,
      global: cacheIndex,
      lazy: {
        arrayType: lazyType,
        global: tx.physicalIndex(lazyIndexCache.global),
        hashedType: layout.hashedStrTypeIdx,
      },
    }),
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
    { id: OBJECT_PROTOTYPE_ID, receiver: [{ op: "global.get", index: d.objectPrototype }] as Instr[] },
    ...d.objects.map(({ id, global }) => ({ id, receiver: [{ op: "global.get", index: global }] as Instr[] })),
    ...d.entries.map(({ id, singleton }) => ({
      id,
      receiver: [{ op: "global.get", index: singleton }, { op: "extern.convert_any" }] as Instr[],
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
    defineArray: arrays.define.handle,
    indexKey: arrays.indexKey.handle,
    anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
  });
}

const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;
type Body = Extract<Row, { body: unknown }>["body"];
function arrayOperation(kind: "read" | "pop" | "shift" | "push" | "index" | "field"): Row {
  const params = kind === "pop" || kind === "shift" ? [EXTERNREF] : [EXTERNREF, kind === "index" ? F64 : EXTERNREF];
  const body: Body = ({ kernel, arrays, storage }, tx) => {
    if (!arrays) return MISSED_ARRAY_READ;
    const operands = nativeBuiltinFunctionOperands(tx, kernel);
    if (kind !== "push") return buildArrayTail(operands, arrays.indexKey.handle, { kind });
    return buildArrayTail(operands, arrays.indexKey.handle, {
      kind,
      arrayPrototype: nativeArrayPrototypeGlobal(operands.objects),
      objectPrototype: operands.objectPrototype,
      objGrowIdx: storage.grow.handle,
      objInsertIdx: storage.insert.handle,
    });
  };
  return { signature: { params, results: [EXTERNREF] }, body };
}

const MISSED_ARRAY_READ: SourceObjectDefinition = { locals: [], body: [{ op: "ref.null.extern" }] };

const backwardArrayScanRow: Row = {
  signature: { params: [EXTERNREF, EXTERNREF, EXTERNREF, I32, EXTERNREF], results: [EXTERNREF] },
  own: [
    {
      name: "backward-scan-index",
      signature: { params: [EXTERNREF, F64], results: [EXTERNREF] },
      servedAs: "js.object.try-array-index-read",
      body: () => MISSED_ARRAY_READ,
    },
    {
      name: "backward-scan-field",
      signature: { params: [EXTERNREF, EXTERNREF], results: [EXTERNREF] },
      servedAs: "js.object.try-element-field-read",
      body: () => MISSED_ARRAY_READ,
    },
  ],
  body: ({ kernel, arrays }, tx, _records, [indexRead, fieldRead]) => {
    if (!arrays || indexRead === undefined || fieldRead === undefined) return MISSED_ARRAY_READ;
    return buildArrayTail(nativeBuiltinFunctionOperands(tx, kernel), arrays.indexKey.handle, {
      kind: "scan",
      indexRead,
      fieldRead,
    });
  },
};

/** (#7574, #7710) The row of an own-key list `contract`, a fresh realm array of the object's keys. */
const ownKeyListRow = (contract: OwnKeyListContract): Row => ({
  signature: { params: [EXTERNREF], results: [EXTERNREF] },
  body: ({ kernel, arrays }, tx) => nativeRealmOwnKeyListDefinition(tx, kernel, arrays, contract),
});

export const ARRAY_ACCESS_ROWS: Record<
  | "js.object.try-array-push-one"
  | "js.object.try-array-pop"
  | "js.object.try-array-shift"
  | "js.object.try-array-tail-read"
  | "js.object.try-array-backward-mask-scan"
  | "js.object.try-scope-scan-guard"
  | "js.object.try-array-index-read"
  | "js.object.try-element-field-read",
  Row
> = {
  "js.object.try-array-push-one": arrayOperation("push"),
  "js.object.try-array-pop": arrayOperation("pop"),
  "js.object.try-array-shift": arrayOperation("shift"),
  "js.object.try-array-tail-read": arrayOperation("read"),
  "js.object.try-array-backward-mask-scan": backwardArrayScanRow,
  "js.object.try-scope-scan-guard": {
    signature: {
      params: [
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
        I32,
        EXTERNREF,
        EXTERNREF,
        EXTERNREF,
      ],
      results: [I32],
    },
    body: () => ({ locals: [], body: [{ op: "i32.const", value: 0 }] }),
  },
  "js.object.try-array-index-read": arrayOperation("index"),
  "js.object.try-element-field-read": arrayOperation("field"),
};

export const KEY_LIST_ROWS: Record<
  | "js.object.own-names"
  | "js.object.own-enumerable-names"
  | "js.object.own-symbols"
  | "js.object.own-keys"
  | "js.object.for-in-keys"
  | "js.object.key-list-length"
  | "js.object.key-list-get",
  Row
> = {
  "js.object.own-names": ownKeyListRow("js.object.own-names"),
  "js.object.own-enumerable-names": ownKeyListRow("js.object.own-enumerable-names"),
  "js.object.own-symbols": ownKeyListRow("js.object.own-symbols"),
  "js.object.own-keys": ownKeyListRow("js.object.own-keys"),
  "js.object.for-in-keys": {
    signature: { params: [EXTERNREF], results: [EXTERNREF] },
    body: ({ kernel }, tx) =>
      buildForInKeysDefinition({
        ...nativeBuiltinFunctionOperands(tx, kernel),
        ownKeys: kernel.functions.ownKeys.handle,
        ownDescriptor: kernel.functions.ownDescriptor.handle,
        anyStrTypeIdx: nativeBuiltinFunctionRequestDependencies(tx, kernel.requests).strings.layout.anyStrTypeIdx,
        ...(kernel.storedOwnKeys && { storedOwnKeys: kernel.storedOwnKeys.handle }),
      }),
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
