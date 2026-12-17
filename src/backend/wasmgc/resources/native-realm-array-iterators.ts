// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114) The realm's array iterators (§23.1.5): the carrier, a subtype of the ordinary object with the private slots
 * of `realm-array-iterator-bodies.ts`, and the rows of `js.object.create-array-iterator` and
 * `js.object.array-iterator-*` ({@link ARRAY_ITERATOR_STORAGE_ROWS}).
 */
import { ARRAY_ITERATOR_PROTOTYPE_ID, REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  ARRAY_ITERATOR_FIELD,
  buildArrayIteratorAdvance,
  buildArrayIteratorCreate,
  buildArrayIteratorField,
  type ArrayIteratorOperands,
} from "../../../runtime/wasmgc/values/realm-array-iterator-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** The array iterator carrier over the extensible ordinary `object`. */
export function reserveNativeRealmArrayIterators(tx: PhysicalModuleReservations, key: string, object: TypeReservation) {
  const shape = object.object;
  if (shape.kind !== "struct" || shape.final !== false || shape.fields.length !== ARRAY_ITERATOR_FIELD.object)
    throw new Error("native realm array iterators: the ordinary carrier is not extensible");
  return tx.reserveType(key, {
    kind: "struct",
    name: "$RealmArrayIterator",
    final: true,
    superTypeIdx: object.typeIndex,
    fields: [
      ...shape.fields,
      { name: "[[IteratedObject]]", type: EXT, mutable: true },
      { name: "[[ArrayIteratorNextIndex]]", type: F64, mutable: true },
      { name: "[[ArrayIterationKind]]", type: I32, mutable: false },
    ],
  });
}

/** What the storage rows read of the source objects' dependencies. */
export interface ArrayIteratorStorageDependencies {
  /** Where the realm holds array iterators: their carrier. */
  readonly arrayIterators?: TypeReservation;
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function storageOperands(
  { arrayIterators }: ArrayIteratorStorageDependencies,
  tx: PhysicalModuleReservations,
): ArrayIteratorOperands {
  if (!arrayIterators) throw new Error("native realm array iterators: missing array iterator storage");
  return { iteratorTypeIdx: tx.physicalIndex(arrayIterators) };
}

const fieldRow = (field: keyof typeof ARRAY_ITERATOR_FIELD, result: typeof EXT | typeof F64 | typeof I32) => ({
  signature: { params: [EXT], results: [result] },
  body: (dependencies: ArrayIteratorStorageDependencies, tx: PhysicalModuleReservations) =>
    buildArrayIteratorField(storageOperands(dependencies, tx), field),
});

/** The rows of `js.object.create-array-iterator` and `js.object.array-iterator-*` (`realm-array-iterator-bodies.ts`). */
export const ARRAY_ITERATOR_STORAGE_ROWS = {
  "js.object.create-array-iterator": {
    signature: { params: [EXT, I32], results: [EXT] },
    body: (dependencies: ArrayIteratorStorageDependencies, tx: PhysicalModuleReservations) => {
      const { objects, initializer } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      const prototype = objects.find(({ id }) => id === ARRAY_ITERATOR_PROTOTYPE_ID);
      if (!prototype) throw new Error("native realm array iterators: %ArrayIteratorPrototype% is not held");
      return buildArrayIteratorCreate({
        ...storageOperands(dependencies, tx),
        objectTypeIdx: dependencies.layouts.object.typeIndex,
        mapTypeIdx: dependencies.layouts.propMap.typeIndex,
        initializer,
        prototype: prototype.global,
        brand: REALM_BRAND.arrayIterator,
      });
    },
  },
  "js.object.array-iterator-object": fieldRow("object", EXT),
  "js.object.array-iterator-index": fieldRow("index", F64),
  "js.object.array-iterator-kind": fieldRow("kind", I32),
  "js.object.array-iterator-advance": {
    signature: { params: [EXT, EXT, F64], results: [] },
    body: (dependencies: ArrayIteratorStorageDependencies, tx: PhysicalModuleReservations) =>
      buildArrayIteratorAdvance(storageOperands(dependencies, tx)),
  },
} as const;
