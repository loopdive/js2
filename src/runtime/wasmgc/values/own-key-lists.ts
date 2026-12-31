// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { FuncHandle } from "../../../wasm/model/instructions.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import {
  block,
  ifEmpty,
  localSlotTable,
  localGet as get,
  localSet as set,
  f64Const,
  i32Const,
  globalGet,
  i32Local,
} from "./emit-idioms.js";
import { appendToFreshArray, type FreshArrayAppend, type Definition } from "./dense-array-bodies.js";
import { ORDINARY_OBJECT_DESCRIPTOR_ENCODING as flags } from "./ordinary-object-descriptor-common.js";
import {
  admitPlainObject,
  scanSlots,
  eachEntry,
  refuseSymbol,
  SCAN_DEPTH,
  type SymbolScanOperands,
} from "./plain-own-entries.js";
import { TABLE_WALK_LOCALS, tableWalkFrom } from "./global-key-bodies.js";
import {
  abortAtPartialReceivers,
  eachGlobalObjectKey,
  eachOwnKey,
  type NamedOwnKeyReceiver,
  namesBesideUnstored,
  type GlobalObjectNameOperands,
  type OwnKeyWalkOperands,
  type PartialOwnKeyReceiver,
} from "./own-key-walk-bodies.js";

/** A live Symbol, even a non-enumerable one, needs the full walk for creation order.
 * Plain objects store every own key, so finishing the scan proves the fresh array is the answer. */
function emptySymbolList(d: SymbolScanOperands, array: number, first: number): Definition {
  const { locals, at } = localSlotTable(first, scanSlots(d));
  return {
    locals,
    body: [
      block([
        ...admitPlainObject(d, at.owner),
        ...eachEntry(d, at, at.owner, refuseSymbol(d, at, SCAN_DEPTH)),
        get(array),
        { op: "return" },
      ]),
    ],
  };
}

/**
 * GetOwnPropertyKeys with type string, returning a fresh realm array (`keys: "strings"`); (#7710) only the keys whose
 * own property is enumerable (EnumerableOwnProperties with kind key, `"enumerable-strings"`); (#8644)
 * GetOwnPropertyKeys with type symbol (`"symbols"`); (#8005) every own key, Symbols included ([[OwnPropertyKeys]],
 * `"all"`). Each reads the keys by the realm's own-key walk, but (#9011) the names of the global object, whose table
 * knows those its storage lacks.
 */
export function buildOwnKeyListDefinition(
  d: OwnKeyWalkOperands &
    SymbolScanOperands & {
      readonly createArray: FuncHandle;
      readonly arrays: FreshArrayAppend;
      readonly anyStrTypeIdx: number;
      readonly sameValue: FuncHandle;
      /** The receivers whose own names the realm does not hold all of, each with (#7739) its row's named abort. */
      readonly partialReceivers: readonly PartialOwnKeyReceiver[];
      /** (#9787) Those whose names it knows beside the stored ones. */
      readonly namedReceivers: readonly NamedOwnKeyReceiver[];
      readonly keys: "strings" | "enumerable-strings" | "symbols" | "all";
    } & GlobalObjectNameOperands,
): Definition {
  const [keys, array, index, key, word] = [1, 2, 3, 4, 5];
  const absent = d.keys === "symbols" ? emptySymbolList(d, array, word) : undefined;
  const enumerableOnly = d.keys === "enumerable-strings";
  const append = () => appendToFreshArray(d.arrays, [get(array)], [get(key)]);
  const enumerable = (): NeutralInstr[] => [
    get(word),
    i32Const(flags.enumerable),
    { op: "i32.and" },
    ifEmpty(append()),
  ];
  const listed = (): NeutralInstr[] =>
    d.keys === "all"
      ? append()
      : [
          get(key),
          { op: "value.to_object" },
          { op: "object.is", type: d.anyStrTypeIdx },
          ...(d.keys === "symbols" ? [{ op: "i32.eqz" } as const] : []),
          ifEmpty(enumerableOnly ? enumerable() : append()),
        ];
  const globalObject = d.keys === "symbols" ? undefined : d.globalObject;
  const walked = { keys, index, key, ...(enumerableOnly ? { word } : {}) };
  return {
    locals: [
      { name: "keys", type: { kind: "externref" } },
      { name: "array", type: { kind: "externref" } },
      i32Local("index"),
      { name: "key", type: { kind: "externref" } },
      ...(enumerableOnly ? [i32Local("word")] : []),
      ...(globalObject ? TABLE_WALK_LOCALS : []),
      ...(absent?.locals ?? []),
    ],
    body: [
      ...abortAtPartialReceivers(d.partialReceivers, [get(0)]),
      f64Const(0),
      { op: "call", funcIdx: d.createArray },
      set(array),
      ...(globalObject
        ? [
            get(0),
            globalGet(globalObject.object),
            { op: "call", funcIdx: d.sameValue } as const,
            ifEmpty([
              ...eachGlobalObjectKey(
                { ...d, globalObject },
                [get(0)],
                { walk: tableWalkFrom(enumerableOnly ? word + 1 : word), ...walked },
                listed,
              ),
              get(array),
              { op: "return" },
            ]),
          ]
        : []),
      ...(absent?.body ?? []),
      ...eachOwnKey(d, [get(0)], walked, listed(), namesBesideUnstored(d, d.namedReceivers, [get(0)], walked, append)),
      get(array),
    ],
  };
}
