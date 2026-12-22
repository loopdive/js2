// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { COLLECTION_BRAND, KEYED_COLLECTIONS } from "./keyed-collections.js";
import type { RealmMethod } from "./realm-method.js";

/**
 * (#8570) §26.1-26.2: WeakRef and FinalizationRegistry (each of length 1), whose objects hold values weakly, with
 * their prototypes' methods. `dynamic-weak-holders.ts` has an algorithm for each method, and stores such an object in
 * a keyed collection's carrier.
 */
export const WEAK_HOLDERS = Object.freeze([
  { name: "WeakRef", methods: [["deref", 0, ["RequireInternalSlot"]]] },
  {
    name: "FinalizationRegistry",
    methods: [
      ["register", 2, ["RequireInternalSlot", "CanBeHeldWeakly", "SameValue"]],
      ["unregister", 1, ["RequireInternalSlot", "CanBeHeldWeakly", "SameValue"]],
    ],
  },
] as const satisfies readonly { readonly name: string; readonly methods: readonly RealmMethod[] }[]);
type WeakHolder = (typeof WEAK_HOLDERS)[number];
export type WeakHolderName = WeakHolder["name"];
export type WeakHolderMethod = WeakHolder["methods"][number][0];

/** The brand of each holder's internal slots, in the numbering of the catalog's `REALM_BRAND`. */
export const WEAK_HOLDER_BRAND = { WeakRef: 0x20000000, FinalizationRegistry: 0x40000000 } as const;

/** Every object stored in the collection carrier, in the order of `js.object.create-collection`'s selector. */
export const COLLECTION_CARRIED: readonly { readonly name: string; readonly brand: number }[] = Object.freeze([
  ...KEYED_COLLECTIONS.map(({ name }) => ({ name, brand: COLLECTION_BRAND[name] })),
  ...WEAK_HOLDERS.map(({ name }) => ({ name, brand: WEAK_HOLDER_BRAND[name] })),
]);
/** The selector of `js.object.create-collection` that creates a `name`. */
export const weakHolderSelector = (name: WeakHolderName): number =>
  COLLECTION_CARRIED.findIndex((carried) => carried.name === name);
