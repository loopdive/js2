// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The realm's keyed collections (§24.1-24.4): the one carrier type every collection is, a subtype of the
 * ordinary object with the private slots of `realm-collection-bodies.ts`; the `size` getters the realm holds, each
 * `__realm_<name>_size(this)`, the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`); and the storage contracts' rows of the source objects
 * ({@link COLLECTION_STORAGE_ROWS}).
 */
import { COLLECTION_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinFailure } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionBodyOperands } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import {
  COLLECTION_FIELD,
  buildCollectionClear,
  buildCollectionCreate,
  buildCollectionEntry,
  buildCollectionFind,
  buildCollectionNext,
  buildCollectionPut,
  buildCollectionRemove,
  buildCollectionSize,
  createRealmCollection,
  type CollectionOperands,
} from "../../../runtime/wasmgc/values/realm-collection-bodies.js";
import {
  KEYED_COLLECTIONS,
  collectionSizeGetterId,
  type KeyedCollection,
} from "../../../shared/contracts/keyed-collections.js";
import type { Instr } from "../../../wasm/model/instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** Whether a realm that uses `features` stores keyed collections: it creates one, or runs a method that reads one. */
export const usesCollectionStorage = (features: readonly string[]): boolean =>
  features.some((feature) => feature === "js.object.create-collection" || feature.startsWith("js.object.collection-"));

/** The collections whose `size` getter a realm with the intrinsics `intrinsics` holds. */
export const heldCollectionSizes = (intrinsics: readonly string[]): KeyedCollection[] =>
  KEYED_COLLECTIONS.filter(({ name, weak }) => !weak && intrinsics.includes(collectionSizeGetterId(name)));

/** The collection carrier over the extensible ordinary `object` and the argument `vector`, and `sized`'s getters. */
export function reserveNativeRealmCollections(
  tx: PhysicalModuleReservations,
  key: string,
  { object, vector }: { readonly object: TypeReservation; readonly vector: TypeReservation },
  sized: readonly KeyedCollection[],
) {
  const shape = object.object;
  if (shape.kind !== "struct" || shape.final !== false || shape.fields.length !== COLLECTION_FIELD.keys)
    throw new Error("native realm collections: the ordinary carrier is not extensible");
  const entries = { kind: "ref", typeIdx: vector.typeIndex } as const;
  const carrier = tx.reserveType(key, {
    kind: "struct",
    name: "$RealmCollection",
    final: true,
    superTypeIdx: object.typeIndex,
    fields: [
      ...shape.fields,
      { name: "[[Keys]]", type: entries, mutable: false },
      { name: "[[Values]]", type: entries, mutable: false },
      { name: "[[Size]]", type: { kind: "i32" }, mutable: true },
    ],
  });
  const getters = sized.map(({ name }) => ({
    name,
    token: tx.reserveFunction(`${key}:${name}:size`, `__realm_${name}_size`, { params: [EXT], results: [EXT] }),
  }));
  return Object.freeze({
    carrier,
    algorithms: Object.freeze(
      Object.fromEntries(getters.map(({ name, token }) => [collectionSizeGetterId(name), token])),
    ),
    functions: Object.freeze(getters.map(({ token }) => token)),
    fill(kernel: BuiltinFunctionBodyOperands): void {
      const collectionTypeIdx = tx.physicalIndex(carrier);
      for (const { name, token } of getters)
        tx.fillFunction(
          token,
          buildCollectionSize({ collectionTypeIdx }, COLLECTION_BRAND[name], kernel.boxNumber, builtinFailure(kernel)),
        );
    },
  });
}
export type NativeRealmCollections = ReturnType<typeof reserveNativeRealmCollections>;

/** What the storage rows read of the source objects' dependencies. */
export interface CollectionStorageDependencies {
  /** Where the realm stores keyed collections: their carrier. */
  readonly collections?: TypeReservation;
  readonly layouts: NativeObjectLayoutReservations;
  readonly kernel: NativeBuiltinFunctionReservations;
}

function storageOperands(
  { collections, layouts, kernel }: CollectionStorageDependencies,
  tx: PhysicalModuleReservations,
): CollectionOperands {
  if (!collections) throw new Error("native realm collections: missing collection storage");
  const d = nativeBuiltinFunctionOperands(tx, kernel);
  return {
    collectionTypeIdx: tx.physicalIndex(collections),
    objectTypeIdx: layouts.object.typeIndex,
    mapTypeIdx: layouts.propMap.typeIndex,
    vectorTypeIdx: d.vectorTypeIdx,
    vectorArrayTypeIdx: d.vectorArrayTypeIdx,
    newVector: d.newVector,
    push: d.push,
    sameValue: d.sameValue,
  };
}

/** The rows of `js.object.create-collection` and `js.object.collection-*` (`realm-collection-bodies.ts`). */
export const COLLECTION_STORAGE_ROWS = {
  "js.object.create-collection": {
    signature: { params: [I32], results: [EXT] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) => {
      const d = storageOperands(dependencies, tx);
      const { objects, initializer } = nativeBuiltinFunctionOperands(tx, dependencies.kernel);
      return buildCollectionCreate(
        KEYED_COLLECTIONS.flatMap(({ name }, selector) => {
          const prototype = objects.find(({ id }) => id === `%${name}.prototype%`);
          if (!prototype) return [];
          const held: Instr[] = [
            { op: "call", funcIdx: initializer },
            { op: "global.get", index: prototype.global },
          ];
          return [{ selector, create: createRealmCollection(d, held, COLLECTION_BRAND[name]) }];
        }),
      );
    },
  },
  "js.object.collection-find": {
    signature: { params: [EXT, EXT], results: [F64] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionFind(storageOperands(dependencies, tx)),
  },
  "js.object.collection-next": {
    signature: { params: [EXT, F64], results: [F64] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionNext(storageOperands(dependencies, tx)),
  },
  "js.object.collection-entry": {
    signature: { params: [EXT, F64, I32], results: [EXT] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionEntry(storageOperands(dependencies, tx)),
  },
  "js.object.collection-put": {
    signature: { params: [EXT, F64, EXT, EXT], results: [] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionPut(storageOperands(dependencies, tx)),
  },
  "js.object.collection-remove": {
    signature: { params: [EXT, F64], results: [] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionRemove(storageOperands(dependencies, tx)),
  },
  "js.object.collection-clear": {
    signature: { params: [EXT], results: [] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionClear(storageOperands(dependencies, tx)),
  },
} as const;
