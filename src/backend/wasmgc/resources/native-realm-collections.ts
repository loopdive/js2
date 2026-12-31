// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The realm's keyed collections (§24.1-24.4): the one carrier type every collection is, a subtype of the
 * ordinary object with the private slots of `realm-collection-bodies.ts`; the `size` getters the realm holds, each
 * `__realm_<name>_size(this)`, the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`); and the storage contracts' rows of the source objects
 * ({@link COLLECTION_STORAGE_ROWS}).
 */
import { OBJECT_FIELD_COUNT } from "../../../runtime/wasmgc/values/object-layouts.js";
import { builtinFailure } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionBodyOperands } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { buildKeyHashDefinition, type KeyHashOperands } from "../../../runtime/wasmgc/values/key-hash-body.js";
import {
  buildCollectionAfter,
  buildCollectionClear,
  buildCollectionCompact,
  buildCollectionCreate,
  buildCollectionEntry,
  buildCollectionFind,
  buildCollectionIndexAdd,
  buildCollectionNext,
  buildCollectionPut,
  buildCollectionRemove,
  buildCollectionSize,
  type CollectionOperands,
} from "../../../runtime/wasmgc/values/realm-collection-bodies.js";
import {
  KEYED_COLLECTIONS,
  SIZED_COLLECTIONS,
  collectionSizeGetterId,
  type KeyedCollection,
} from "../../../shared/contracts/keyed-collections.js";
import { REALM_BRAND } from "../../../shared/contracts/realm-brands.js";
import { COLLECTION_CARRIED } from "../../../shared/contracts/weak-holders.js";
import type { NeutralInstr } from "../../../wasm/model/neutral-instructions.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";
import { nativeBuiltinFunctionOperands, type NativeBuiltinFunctionReservations } from "./native-builtin-functions.js";
import type { NativeObjectLayoutReservations } from "./native-object-layouts.js";
import { optionalFieldIndex, reserveSlotCarrier } from "./native-slot-carriers.js";

const EXT = { kind: "externref" } as const;
const I32 = { kind: "i32" } as const;
const F64 = { kind: "f64" } as const;

/** Whether a realm that uses `features` stores keyed collections: it creates one, or runs a method that reads one. */
export const usesCollectionStorage = (features: readonly string[]): boolean =>
  features.some((feature) => feature === "js.object.create-collection" || feature.startsWith("js.object.collection-"));

/** The collections whose `size` getter a realm with the intrinsics `intrinsics` holds. */
export const heldCollectionSizes = (intrinsics: readonly string[]): KeyedCollection[] =>
  SIZED_COLLECTIONS.filter(({ name }) => intrinsics.includes(collectionSizeGetterId(name)));

/** The collection carrier over the extensible ordinary `object` and the argument `vector`, and `sized`'s getters. */
export function reserveNativeRealmCollections(
  tx: PhysicalModuleReservations,
  key: string,
  { object, vector }: { readonly object: TypeReservation; readonly vector: TypeReservation },
  sized: readonly KeyedCollection[],
) {
  const entries = { kind: "ref", typeIdx: vector.typeIndex } as const;
  const index = tx.reserveType(`${key}:index`, {
    kind: "array",
    name: "$CollectionIndex",
    element: I32,
    mutable: true,
  });
  // Of the optional fields following the ordinary prefix only the private list is a typed
  // reference. An identity hash alone is an eqref. The loader needs the slot, not a debug name.
  const list =
    object.object.kind === "struct" && object.object.fields[OBJECT_FIELD_COUNT]?.type.kind === "ref_null"
      ? OBJECT_FIELD_COUNT
      : undefined;
  const carrier = reserveSlotCarrier(tx, key, "$RealmCollection", object, [
    { name: "[[Keys]]", type: entries, mutable: false },
    { name: "[[Values]]", type: entries, mutable: false },
    { name: "[[Size]]", type: I32, mutable: true, ...(list !== undefined && { weakCollectionList: list }) },
    { name: "first", type: I32, mutable: true },
    { name: "index", type: { kind: "ref_null", typeIdx: index.typeIndex }, mutable: true },
    { name: "filled", type: I32, mutable: true },
    { name: "whole", type: I32, mutable: true },
    { name: "dropped", type: I32, mutable: true },
    { name: "places", type: { kind: "ref_null", typeIdx: index.typeIndex }, mutable: true },
  ]);
  const keyHash = tx.reserveFunction(`${key}:key-hash`, "__realm_key_hash", { params: [EXT, I32], results: [I32] });
  const indexAdd = tx.reserveFunction(`${key}:index-add`, "__realm_collection_index_add", {
    params: [EXT, I32, I32],
    results: [I32],
  });
  const compact = tx.reserveFunction(`${key}:compact`, "__realm_collection_compact", { params: [EXT], results: [] });
  const identities = tx.reserveGlobal(`${key}:identities`, `${key}:identities`, I32, true);
  const getters = sized.map(({ name }) => ({
    name,
    token: tx.reserveFunction(`${key}:${name}:size`, `__realm_${name}_size`, { params: [EXT], results: [EXT] }),
  }));
  return Object.freeze({
    carrier,
    index,
    keyHash,
    indexAdd,
    compact,
    types: Object.freeze([index, carrier]),
    globals: Object.freeze([identities]),
    algorithms: Object.freeze(
      Object.fromEntries(getters.map(({ name, token }) => [collectionSizeGetterId(name), token])),
    ),
    functions: Object.freeze([...getters.map(({ token }) => token), keyHash, indexAdd, compact]),
    fill(kernel: BuiltinFunctionBodyOperands, hashed: Omit<KeyHashOperands, "identityField" | "identities">): void {
      tx.fillGlobal(identities, [{ op: "i32.const", value: 0 }]);
      tx.fillFunction(
        keyHash,
        buildKeyHashDefinition({
          ...hashed,
          identityField: optionalFieldIndex(object, "identityHash"),
          identities: tx.physicalIndex(identities),
        }),
      );
      const collectionTypeIdx = tx.physicalIndex(carrier);
      const { firstSlot, vectorTypeIdx, vectorArrayTypeIdx } = kernel;
      const layout = { collectionTypeIdx, firstSlot, vectorTypeIdx, vectorArrayTypeIdx, indexTypeIdx: index.typeIndex };
      tx.fillFunction(indexAdd, buildCollectionIndexAdd(layout));
      tx.fillFunction(compact, buildCollectionCompact(layout));
      for (const { name, token } of getters)
        tx.fillFunction(
          token,
          buildCollectionSize(
            { collectionTypeIdx, firstSlot },
            REALM_BRAND[name],
            kernel.boxNumber,
            builtinFailure(kernel),
          ),
        );
    },
  });
}
export type NativeRealmCollections = ReturnType<typeof reserveNativeRealmCollections>;

/** Pair each reserved size reader with the getter object from this realm. */
export function collectionSizeSlots(
  tx: PhysicalModuleReservations,
  kernel: NativeBuiltinFunctionReservations,
  collections: NativeRealmCollections,
) {
  return Object.entries(collections.algorithms).flatMap(([id, reader]) => {
    const entry = kernel.entries.find((item) => item.id === id);
    return entry
      ? [{ type: entry.type.typeIndex, singleton: tx.physicalIndex(entry.singleton), read: tx.physicalIndex(reader) }]
      : [];
  });
}

/** What the storage rows read of the source objects' dependencies. */
export interface CollectionStorageDependencies {
  /** Where the realm stores keyed collections. */
  readonly collections?: Pick<NativeRealmCollections, "carrier" | "index" | "keyHash" | "indexAdd" | "compact">;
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
    collectionTypeIdx: tx.physicalIndex(collections.carrier),
    indexTypeIdx: collections.index.typeIndex,
    keyHash: collections.keyHash.handle,
    indexAdd: collections.indexAdd.handle,
    compact: collections.compact.handle,
    firstSlot: d.firstSlot,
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
        d,
        COLLECTION_CARRIED.flatMap((name, selector) => {
          const prototype = objects.find(({ id }) => id === `%${name}.prototype%`);
          if (!prototype) return [];
          return {
            selector,
            prototype: [
              { op: "call", funcIdx: initializer },
              { op: "global.get", index: prototype.global },
            ],
            brand: REALM_BRAND[name],
            keyed: KEYED_COLLECTIONS.some((collection) => collection.name === name && collection.keyed),
          };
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
  "js.object.collection-after": {
    signature: { params: [EXT, F64], results: [F64] },
    body: (dependencies: CollectionStorageDependencies, tx: PhysicalModuleReservations) =>
      buildCollectionAfter(storageOperands(dependencies, tx)),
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
