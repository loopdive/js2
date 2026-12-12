// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7933) The realm's keyed collections (§24.1-24.4): the one carrier type every collection is, a subtype of the
 * ordinary object with the private slots of `realm-collection-bodies.ts`, and the `size` getters the realm holds,
 * each `__realm_<name>_size(this)`: the algorithm its kernel entry calls
 * (`NativeBuiltinFunctionDependencies.algorithms`).
 */
import { COLLECTION_BRAND } from "../../../runtime/contracts/native-realm-catalog.js";
import { builtinFailure } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import type { BuiltinFunctionBodyOperands } from "../../../runtime/wasmgc/values/builtin-function-bodies.js";
import { COLLECTION_FIELD, buildCollectionSize } from "../../../runtime/wasmgc/values/realm-collection-bodies.js";
import {
  KEYED_COLLECTIONS,
  collectionSizeGetterId,
  type KeyedCollection,
} from "../../../shared/contracts/keyed-collections.js";
import type { PhysicalModuleReservations, TypeReservation } from "../../../wasm/physical/module-reservations.js";

const EXT = { kind: "externref" } as const;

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
