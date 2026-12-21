// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114) The realm's iterator objects (§23.1.5, (#8126) §24.1.5, §24.2.5, (#8129) §22.1.5): the carrier, a subtype of the ordinary
 * object with the private slots of `realm-iterator-bodies.ts`, and the rows of `js.object.create-*-iterator` and
 * `js.object.iterator-*` ({@link ITERATOR_STORAGE_ROWS}).
 */
import {
  ITERATOR_OBJECTS,
  ITERATOR_OBJECT_KINDS,
  LAZY_ITERATOR_KINDS,
  LAZY_ITERATOR_OBJECTS,
  iteratorPrototypeId,
  lazyIteratorPrototypeId,
} from "../../../runtime/contracts/iterator-objects.js";
import { REALM_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import {
  ITERATOR_FIELD,
  buildIteratorAdvance,
  buildIteratorCreate,
  buildIteratorField,
  type IteratorOperands,
} from "../../../runtime/wasmgc/values/realm-iterator-bodies.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** The ids of the iterator objects' prototypes: a realm that holds any holds their carrier. */
export const ITERATOR_PROTOTYPE_IDS: readonly string[] = [
  ...ITERATOR_OBJECT_KINDS.map(iteratorPrototypeId),
  ...LAZY_ITERATOR_KINDS.map(lazyIteratorPrototypeId),
];

/** The iterator carrier over the extensible ordinary `object`. */
export function reserveNativeRealmIterators(tx: PhysicalModuleReservations, key: string, object: TypeReservation) {
  const shape = object.object;
  if (shape.kind !== "struct" || shape.final !== false || shape.fields.length !== ITERATOR_FIELD.object)
    throw new Error("native realm iterators: the ordinary carrier is not extensible");
  return tx.reserveType(key, {
    kind: "struct",
    name: "$RealmIterator",
    final: true,
    superTypeIdx: object.typeIndex,
    fields: [
      ...shape.fields,
      { name: "[[IteratedObject]]", type: EXT, mutable: true },
      { name: "[[NextIndex]]", type: F64, mutable: true },
      { name: "[[IterationKind]]", type: I32, mutable: false },
    ],
  });
}

/** What the storage rows read of the source objects' dependencies. */
export interface IteratorStorageDependencies {
  /** Where the realm holds iterator objects: their carrier. */
  readonly iterators?: TypeReservation;
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function storageOperands({ iterators }: IteratorStorageDependencies, tx: PhysicalModuleReservations): IteratorOperands {
  if (!iterators) throw new Error("native realm iterators: missing iterator storage");
  return { iteratorTypeIdx: tx.physicalIndex(iterators) };
}

const fieldRow = (field: keyof typeof ITERATOR_FIELD, result: typeof EXT | typeof F64 | typeof I32) => ({
  signature: { params: [EXT], results: [result] },
  body: (dependencies: IteratorStorageDependencies, tx: PhysicalModuleReservations) =>
    buildIteratorField(storageOperands(dependencies, tx), field),
});

/** The row of the contract creating an iterator object of a family, with its prototype and brand. */
const createRow = (family: { readonly prototype: string; readonly brand: keyof typeof REALM_BRAND }) => ({
  signature: { params: [EXT, I32], results: [EXT] },
  body: (dependencies: IteratorStorageDependencies, tx: PhysicalModuleReservations) => {
    const { objects, initializer } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
    const id = `%${family.prototype}%`;
    const prototype = objects.find((object) => object.id === id);
    if (!prototype) throw new Error(`native realm iterators: ${id} is not held`);
    return buildIteratorCreate({
      ...storageOperands(dependencies, tx),
      objectTypeIdx: dependencies.layouts.object.typeIndex,
      mapTypeIdx: dependencies.layouts.propMap.typeIndex,
      initializer,
      prototype: prototype.global,
      brand: REALM_BRAND[family.brand],
    });
  },
});

/** The rows of `js.object.create-*-iterator` and `js.object.iterator-*` (`realm-iterator-bodies.ts`). */
export const ITERATOR_STORAGE_ROWS = {
  [ITERATOR_OBJECTS.Array.create]: createRow(ITERATOR_OBJECTS.Array),
  [ITERATOR_OBJECTS.Map.create]: createRow(ITERATOR_OBJECTS.Map),
  [ITERATOR_OBJECTS.Set.create]: createRow(ITERATOR_OBJECTS.Set),
  [ITERATOR_OBJECTS.String.create]: createRow(ITERATOR_OBJECTS.String),
  [LAZY_ITERATOR_OBJECTS.helper.create]: createRow(LAZY_ITERATOR_OBJECTS.helper),
  [LAZY_ITERATOR_OBJECTS.wrapper.create]: createRow(LAZY_ITERATOR_OBJECTS.wrapper),
  "js.object.iterator-object": fieldRow("object", EXT),
  "js.object.iterator-index": fieldRow("index", F64),
  "js.object.iterator-kind": fieldRow("kind", I32),
  "js.object.iterator-advance": {
    signature: { params: [EXT, EXT, F64], results: [] },
    body: (dependencies: IteratorStorageDependencies, tx: PhysicalModuleReservations) =>
      buildIteratorAdvance(storageOperands(dependencies, tx)),
  },
} as const;
