// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10062, #10614) Live entries of the realm's array iteration methods and Array.isArray. */
import type { OrdinaryObjectRuntimeFeature } from "../../../ir/runtime/contracts/manifest.js";
import {
  ARRAY_ITERATOR_NEXT_ID,
  ARRAY_ITERATOR_PROTOTYPE_ID,
  DEFAULT_ITERATORS,
} from "../../../runtime/contracts/native-realm-catalog.js";
import { WELL_KNOWN_SYMBOL_IDS } from "../../../runtime/contracts/well-known-symbols.js";
import {
  buildArrayIterationTest,
  buildArrayMethodsTest,
  buildArrayTestRead,
  type WatchedMethod,
} from "../../../runtime/wasmgc/values/array-iteration-body.js";
import { i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { internedSymbol } from "../../../runtime/wasmgc/values/realm-family-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { heldPrototype, nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import type { NativeSourceObjectOperation } from "./native-source-objects.js";

const ARRAY_PROTOTYPE_ID = "%Array.prototype%";

export function reserveNativeRealmArrayIteration(
  tx: PhysicalModuleReservations,
  key: string,
  entryType: TypeReservation,
  features: readonly OrdinaryObjectRuntimeFeature[],
) {
  if (!features.some((feature) => feature in ARRAY_ITERATION_ROWS)) return undefined;
  const type = { kind: "ref_null", typeIdx: entryType.typeIndex } as const;
  const reserve = (suffix: string, name: string) =>
    tx.reserveGlobal(`${key}:${suffix}`, `__array_${name}_entry`, type, true);
  const iteration =
    features.includes("js.object.iterates-by-indices") || features.includes("js.object.keeps-array-iterator")
      ? ([reserve("iterator", "iterator"), reserve("next", "iterator_next")] as const)
      : undefined;
  const test = features.includes("js.object.try-read-array-test") ? reserve("test", "test") : undefined;
  const globals = Object.freeze([...(iteration ?? []), ...(test ? [test] : [])]);
  return Object.freeze({
    iteration,
    test,
    globals,
    fill(): void {
      for (const global of globals) tx.fillGlobal(global, [{ op: "object.null", type: entryType.typeIndex }]);
    },
  });
}

/** Entries reserved for the operations requested by this program. */
export interface ArrayIterationDependencies {
  readonly arrayIteration?: NonNullable<ReturnType<typeof reserveNativeRealmArrayIteration>>;
}

/** A function of the realm that a program which asks holds. */
function heldMethod(d: ReturnType<typeof nativeBuiltinFunctionOperands>, id: string | undefined): number {
  const entry = d.entries.find((row) => row.id === id);
  if (!entry) throw new Error(`native realm array iteration: ${id} is not held`);
  return entry.singleton;
}

type RowBody = NativeSourceObjectOperation["body"];

/** What both tests look at. */
function watched({ kernel, arrayIteration }: Parameters<RowBody>[0], tx: Parameters<RowBody>[1]) {
  if (!arrayIteration?.iteration) throw new Error("native realm array iteration: missing entries");
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const [valuesEntry, nextEntry] = arrayIteration.iteration;
  const arrayPrototype = heldPrototype(d.objects, ARRAY_PROTOTYPE_ID);
  const iterator: WatchedMethod = {
    prototype: arrayPrototype,
    method: heldMethod(d, DEFAULT_ITERATORS.get(ARRAY_PROTOTYPE_ID)),
    key: internedSymbol(d.boxFamilySymbol, WELL_KNOWN_SYMBOL_IDS.iterator),
    entry: tx.physicalIndex(valuesEntry),
  };
  // The program reaches the prototype of the array iterators only where the realm holds it.
  const iteratorPrototype = d.objects.find(({ id }) => id === ARRAY_ITERATOR_PROTOTYPE_ID);
  const next: WatchedMethod | undefined = iteratorPrototype && {
    prototype: iteratorPrototype.global,
    method: heldMethod(d, ARRAY_ITERATOR_NEXT_ID),
    key: d.text("next"),
    entry: tx.physicalIndex(nextEntry),
  };
  return { d, arrayPrototype, methods: next ? [iterator, next] : [iterator] };
}

/** The rows of the tests' contracts. */
export const ARRAY_ITERATION_ROWS: Readonly<
  Record<
    "js.object.iterates-by-indices" | "js.object.keeps-array-iterator" | "js.object.try-read-array-test",
    NativeSourceObjectOperation
  >
> = {
  "js.object.iterates-by-indices": {
    signature: { params: [{ kind: "externref" }], results: [{ kind: "i32" }] },
    body: (dependencies, tx) => {
      const { arrays } = dependencies;
      // A program that iterates only typed arrays asks, too, and its realm holds no arrays.
      if (!arrays) return { locals: [], body: [i32Const(0)] };
      const { d, arrayPrototype, methods } = watched(dependencies, tx);
      return buildArrayIterationTest(d, arrays.dense.types.arrayTypeIdx, arrayPrototype, methods);
    },
  },
  "js.object.try-read-array-test": {
    signature: { params: [{ kind: "externref" }, { kind: "externref" }], results: [{ kind: "externref" }] },
    body: ({ kernel, arrayIteration }, tx) => {
      if (!arrayIteration?.test) throw new Error("native realm: missing Array.isArray entry");
      return buildArrayTestRead(nativeBuiltinFunctionOperands(tx, kernel), tx.physicalIndex(arrayIteration.test));
    },
  },
  "js.object.keeps-array-iterator": {
    signature: { params: [], results: [{ kind: "i32" }] },
    body: (dependencies, tx) => {
      const { d, methods } = watched(dependencies, tx);
      return buildArrayMethodsTest(d, methods);
    },
  },
};
