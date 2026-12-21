// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) §27.1.3-4: %Iterator% with its statics, and %IteratorPrototype%'s helpers and accessor properties, which the
 * catalog's rows (`native-realm-catalog.ts`, `generatorRows`) read. Their algorithms: `dynamic-iterator-helpers.ts` and
 * `dynamic-lazy-iterators.ts`.
 */
import type { RealmMethod as Member } from "./realm-method.js";

/** %Iterator%, `constructor` of %IteratorPrototype%. */
export const ITERATOR_ID = "%Iterator%";
export const ITERATOR_STATICS: readonly Member[] = [["from", 1, ["GetIteratorFlattenable", "OrdinaryHasInstance"]]];

/** The helpers that consume their iterator before they answer. */
export const EAGER_ITERATOR_HELPERS = ["every", "find", "forEach", "reduce", "some", "toArray"] as const;
/** (#8371) The helpers that answer an iterator over theirs; a helper's index is its object's kind. */
export const LAZY_ITERATOR_HELPERS = ["map", "filter", "take", "drop", "flatMap"] as const;
export type LazyIteratorHelper = (typeof LAZY_ITERATOR_HELPERS)[number];
export type EagerIteratorHelper = (typeof EAGER_ITERATOR_HELPERS)[number];
/** (#8121) %IteratorPrototype%'s methods (§27.1.4.2-13); each takes one argument but `toArray`. */
export const ITERATOR_HELPERS: readonly Member[] = [
  "drop",
  "every",
  "filter",
  "find",
  "flatMap",
  "forEach",
  "map",
  "reduce",
  "some",
  "take",
  "toArray",
].map((name): Member => [name, name === "toArray" ? 0 : 1, ["GetIteratorDirect"]]);

/**
 * (#8121) %IteratorPrototype%'s accessor properties (§27.1.4.1, §27.1.4.14): the key, and how its functions' names
 * spell it. Their getters are native (`native-realm-iterator-accessors.ts`), their setters unmodelled.
 */
export const ITERATOR_PROTOTYPE_ACCESSORS = [
  ["constructor", "constructor"],
  ["Symbol.toStringTag", "[Symbol.toStringTag]"],
] as const;
export const iteratorAccessorId = (kind: "get" | "set", name: string) => `%${kind} IteratorPrototype.${name}%`;
export const ITERATOR_GETTER_IDS = ITERATOR_PROTOTYPE_ACCESSORS.map(([name]) => iteratorAccessorId("get", name));
/** The accessors' getters and setters, held with %IteratorPrototype%. */
export const ITERATOR_PROTOTYPE_ACCESSOR_IDS = [
  ...ITERATOR_GETTER_IDS,
  ...ITERATOR_PROTOTYPE_ACCESSORS.map(([name]) => iteratorAccessorId("set", name)),
];
