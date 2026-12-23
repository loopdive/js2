// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8361) §27.1.3-4: %Iterator% with its statics, %IteratorPrototype%'s accessor properties and the kinds of an iterator
 * helper object, which the catalog's rows (`native-realm-catalog.ts`, `generatorRows`) and the IR algorithms
 * (`dynamic-lazy-iterators.ts`) read.
 */
import type { RealmMethod } from "./realm-method.js";

/** %Iterator%, `constructor` of %IteratorPrototype%. */
export const ITERATOR_ID = "%Iterator%";
export const ITERATOR_STATICS: readonly RealmMethod[] = [
  ["from", 1, ["GetIteratorFlattenable", "OrdinaryHasInstance"]],
  ["concat", 0, ["GetMethod", "GetIteratorDirect"]],
];

/** What makes an iterator helper object, by the name of the method; a kind's index is its selector. */
export const HELPER_OBJECT_KINDS = ["concat"] as const;
export type HelperObjectKind = (typeof HELPER_OBJECT_KINDS)[number];

/**
 * (#8121) %IteratorPrototype%'s accessor properties (§27.1.4.1, §27.1.4.14): the key, and how its functions' names
 * spell it. Their getters are native (`native-realm-iterator-accessors.ts`), their setters unmodelled.
 */
export const ITERATOR_PROTOTYPE_ACCESSORS = [
  ["constructor", "constructor"],
  ["Symbol.toStringTag", "[Symbol.toStringTag]"],
] as const;
export const iteratorAccessorId = (kind: "get" | "set", name: string) => `%${kind} IteratorPrototype.${name}%`;
/** The accessors' getters and setters, held with %IteratorPrototype%: a getter before its setter, as selectors number them. */
export const ITERATOR_PROTOTYPE_ACCESSOR_IDS = ITERATOR_PROTOTYPE_ACCESSORS.flatMap(([name]) => [
  iteratorAccessorId("get", name),
  iteratorAccessorId("set", name),
]);
export const ITERATOR_GETTER_IDS = ITERATOR_PROTOTYPE_ACCESSORS.map(([name]) => iteratorAccessorId("get", name));
