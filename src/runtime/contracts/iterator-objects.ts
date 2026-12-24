// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8114, #8126) The realm's iterator objects: an array iterator (§23.1.5), a Map iterator (§24.1.5), a Set
 * iterator (§24.2.5), (#8129) a String iterator (§22.1.5) and (#8411) a RegExp String iterator (§22.2.9), each a
 * `$RealmIterator` (`realm-iterator-bodies.ts`) branded by its family.
 */
import type { CollectionIterationKind } from "../../shared/contracts/keyed-collections.js";
import type { REALM_BRAND } from "./native-realm-catalog.js";

/**
 * The kinds of an iterator object, each named by the method that creates one (Array.prototype's and
 * %TypedArray%.prototype's `keys`, `values` and `entries`; Map.prototype's and Set.prototype's alike: §24.1.5.1,
 * §24.2.5.1 `key`, `value`, `key+value`); a kind's index is its selector.
 */
export const ITERATION_KINDS = ["keys", "values", "entries"] as const satisfies readonly CollectionIterationKind[];
export type IterationKind = (typeof ITERATION_KINDS)[number];
/** The methods of each iterator object's prototype. */
export const ITERATOR_OBJECT_METHODS = ["next"] as const;

/** A family's prototype name, its @@toStringTag, its brand and the contract that creates one with that prototype. */
export interface IteratorObjectFamily {
  readonly prototype: string;
  /** Absent where the prototype has none of its own. */
  readonly tag?: string;
  readonly brand: keyof typeof REALM_BRAND;
  readonly create: string;
}

export const ITERATOR_OBJECTS = {
  Array: {
    prototype: "ArrayIteratorPrototype",
    tag: "Array Iterator",
    brand: "arrayIterator",
    create: "js.object.create-array-iterator",
  },
  Map: {
    prototype: "MapIteratorPrototype",
    tag: "Map Iterator",
    brand: "mapIterator",
    create: "js.object.create-map-iterator",
  },
  Set: {
    prototype: "SetIteratorPrototype",
    tag: "Set Iterator",
    brand: "setIterator",
    create: "js.object.create-set-iterator",
  },
  String: {
    prototype: "StringIteratorPrototype",
    tag: "String Iterator",
    brand: "stringIterator",
    create: "js.object.create-string-iterator",
  },
  RegExpString: {
    prototype: "RegExpStringIteratorPrototype",
    tag: "RegExp String Iterator",
    brand: "regexpStringIterator",
    create: "js.object.create-regexp-string-iterator",
  },
} as const satisfies Record<string, IteratorObjectFamily>;
export type IteratorObjectKind = keyof typeof ITERATOR_OBJECTS;
export const ITERATOR_OBJECT_KINDS = Object.keys(ITERATOR_OBJECTS) as readonly IteratorObjectKind[];

/**
 * (#8361) The iterators made over others, of the same carrier: an iterator helper object (§27.1.2.1
 * %IteratorHelperPrototype%), whose object slot holds its state (`dynamic-iterator-helper-object.ts`), and (#8371)
 * Iterator.from's wrapper of an iterator that is no %Iterator% (§27.1.3.2.1.1 %WrapForValidIteratorPrototype%), whose
 * object slot holds the record it wraps.
 */
export const LAZY_ITERATOR_OBJECTS = {
  helper: {
    prototype: "IteratorHelperPrototype",
    tag: "Iterator Helper",
    brand: "iteratorHelper",
    create: "js.object.create-iterator-helper",
  },
  wrapper: {
    prototype: "WrapForValidIteratorPrototype",
    brand: "iteratorWrapper",
    create: "js.object.create-iterator-wrapper",
  },
} as const satisfies Record<string, IteratorObjectFamily>;
export type LazyIteratorKind = keyof typeof LAZY_ITERATOR_OBJECTS;
export const LAZY_ITERATOR_KINDS = Object.keys(LAZY_ITERATOR_OBJECTS) as readonly LazyIteratorKind[];
export const LAZY_ITERATOR_METHODS = ["next", "return"] as const;
export type LazyIteratorMethod = (typeof LAZY_ITERATOR_METHODS)[number];
export const lazyIteratorPrototypeId = (kind: LazyIteratorKind): string => `%${LAZY_ITERATOR_OBJECTS[kind].prototype}%`;

/** The iterator objects of the keyed collections that are not weak, by the collection's name. */
export const COLLECTION_ITERATOR_KINDS = ["Map", "Set"] as const satisfies readonly IteratorObjectKind[];
export type CollectionIteratorKind = (typeof COLLECTION_ITERATOR_KINDS)[number];
/** The kind of each collection's default iterator, the method its @@iterator holds (§24.1.3.12, §24.2.3.11). */
export const COLLECTION_DEFAULT_ITERATION = { Map: "entries", Set: "values" } as const satisfies Record<
  CollectionIteratorKind,
  IterationKind
>;

/** The catalog id of the prototype of the iterator objects of `kind`. */
export const iteratorPrototypeId = (kind: IteratorObjectKind): string => `%${ITERATOR_OBJECTS[kind].prototype}%`;
/** The iterator objects of the keyed collection `name`, which `KEYED_COLLECTIONS` gives an iteration method. */
export function collectionIteratorKind(name: string): CollectionIteratorKind {
  const kind = COLLECTION_ITERATOR_KINDS.find((each) => each === name);
  if (kind === undefined) throw new Error(`${name} has no iterator objects`);
  return kind;
}
