// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10062) The realm's test whether an array is iterated by its indices (`array-iteration-body.ts`), in
 * `native-realm-join-stack.ts`' shape: the globals that keep the entries of the two properties it looks at, and the row
 * of its contract, reserved only where the program asks.
 */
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
  type WatchedMethod,
} from "../../../runtime/wasmgc/values/array-iteration-body.js";
import { i32Const } from "../../../runtime/wasmgc/values/emit-idioms.js";
import { internedSymbol } from "../../../runtime/wasmgc/values/realm-family-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { heldPrototype, nativeBuiltinFunctionOperands } from "./native-builtin-functions.js";
import type { NativeSourceObjectOperation } from "./native-source-objects.js";

const ARRAY_PROTOTYPE_ID = "%Array.prototype%";

/** The entries a program that calls `features` keeps; `undefined` where it never asks how an array is iterated. */
export function reserveNativeRealmArrayIteration(
  tx: PhysicalModuleReservations,
  key: string,
  entryType: TypeReservation,
  features: readonly OrdinaryObjectRuntimeFeature[],
) {
  if (!features.some((feature) => feature in ARRAY_ITERATION_ROWS)) return undefined;
  const type = { kind: "ref_null", typeIdx: entryType.typeIndex } as const;
  const iterator = tx.reserveGlobal(`${key}:iterator`, "__array_iterator_entry", type, true);
  const next = tx.reserveGlobal(`${key}:next`, "__array_iterator_next_entry", type, true);
  const globals = Object.freeze([iterator, next]);
  return Object.freeze({
    iterator,
    next,
    globals,
    fill(): void {
      for (const global of globals) tx.fillGlobal(global, [{ op: "object.null", type: entryType.typeIndex }]);
    },
  });
}

/** Where the program asks how an array is iterated: the entries the test keeps. */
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
  if (!arrayIteration) throw new Error("native realm array iteration: missing entries");
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  const arrayPrototype = heldPrototype(d.objects, ARRAY_PROTOTYPE_ID);
  const iterator: WatchedMethod = {
    prototype: arrayPrototype,
    method: heldMethod(d, DEFAULT_ITERATORS.get(ARRAY_PROTOTYPE_ID)),
    key: internedSymbol(d.boxFamilySymbol, WELL_KNOWN_SYMBOL_IDS.iterator),
    entry: tx.physicalIndex(arrayIteration.iterator),
  };
  // The program reaches the prototype of the array iterators only where the realm holds it.
  const iteratorPrototype = d.objects.find(({ id }) => id === ARRAY_ITERATOR_PROTOTYPE_ID);
  const next: WatchedMethod | undefined = iteratorPrototype && {
    prototype: iteratorPrototype.global,
    method: heldMethod(d, ARRAY_ITERATOR_NEXT_ID),
    key: d.text("next"),
    entry: tx.physicalIndex(arrayIteration.next),
  };
  return { d, arrayPrototype, methods: next ? [iterator, next] : [iterator] };
}

/** The rows of the tests' contracts. */
export const ARRAY_ITERATION_ROWS: Readonly<
  Record<"js.object.iterates-by-indices" | "js.object.keeps-array-iterator", NativeSourceObjectOperation>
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
  "js.object.keeps-array-iterator": {
    signature: { params: [], results: [{ kind: "i32" }] },
    body: (dependencies, tx) => {
      const { d, methods } = watched(dependencies, tx);
      return buildArrayMethodsTest(d, methods);
    },
  },
};
