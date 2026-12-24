// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8358) §27.1.3-4: %Iterator% with its statics, and %IteratorPrototype%'s helpers and accessor properties, which the
 * catalog's rows (`native-realm-catalog.ts`, `generatorRows`) read. The methods' algorithms:
 * `dynamic-iterator-helpers.ts`, `dynamic-lazy-helpers.ts`, `dynamic-iterator-concat.ts`, `dynamic-iterator-zip.ts` and
 * `dynamic-iterator-from.ts`.
 */
import type { RealmMethod as Member } from "./realm-method.js";

/** (#9054) The statics of the joint iteration proposal. */
export const ZIPS = ["zip", "zipKeyed"] as const;
export type Zip = (typeof ZIPS)[number];

/** %Iterator%, `constructor` of %IteratorPrototype%. */
export const ITERATOR_ID = "%Iterator%";
export const ITERATOR_STATICS: readonly Member[] = [
  ["from", 1, ["GetIteratorFlattenable", "OrdinaryHasInstance"]],
  ["concat", 0, ["GetMethod", "GetIteratorDirect"]],
  ...ZIPS.map((name): Member => [name, 1, ["GetIteratorFlattenable"]]),
];

/** (#8371) The helpers that answer an iterator over theirs. */
export const LAZY_ITERATOR_HELPERS = ["map", "filter", "take", "drop", "flatMap", "chunks", "windows"] as const;
export type LazyIteratorHelper = (typeof LAZY_ITERATOR_HELPERS)[number];
/**
 * (#8361) What makes an iterator helper object (`dynamic-lazy-iterators.ts`), by the name of the method; a kind's index
 * is its selector.
 */
export const HELPER_OBJECT_KINDS = ["concat", ...LAZY_ITERATOR_HELPERS, ...ZIPS] as const;
export type HelperObjectKind = (typeof HELPER_OBJECT_KINDS)[number];

/** The helpers that consume their iterator before they answer. */
export const EAGER_ITERATOR_HELPERS = [
  "every",
  "find",
  "forEach",
  "includes",
  "join",
  "reduce",
  "some",
  "toArray",
] as const;
/** (#9039) Those whose names are most often an Array's: a program holds each only where it may read an iterator's. */
export const ARRAY_NAMED_HELPERS: ReadonlySet<string> = new Set([
  "includes",
  "join",
] satisfies (typeof EAGER_ITERATOR_HELPERS)[number][]);
export type EagerIteratorHelper = (typeof EAGER_ITERATOR_HELPERS)[number];
/**
 * (#8121) %IteratorPrototype%'s methods (§27.1.4.2-13), and (#9039) those of the proposals `includes`, `join` and
 * chunking (`chunks`, `windows`); each takes one argument but `toArray`.
 */
export const ITERATOR_HELPERS: readonly Member[] = [...EAGER_ITERATOR_HELPERS, ...LAZY_ITERATOR_HELPERS]
  .sort()
  .map((name): Member => [name, name === "toArray" ? 0 : 1, ["GetIteratorDirect"]]);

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
