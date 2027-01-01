// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

/** A prototype member: its name and `length`. */
type Member = readonly [name: string, length: number];

/**
 * The prototype methods that have an algorithm on the Prepared path (`dynamic-collections.ts` holds one for each;
 * (#8126) the iteration kinds create an iterator object, `dynamic-collection-iterators.ts`).
 */
export type CollectionMethod =
  | "add"
  | "clear"
  | "delete"
  | "forEach"
  | "get"
  | "getOrInsert"
  | "getOrInsertComputed"
  | "has"
  | "set"
  | CollectionIterationKind
  | SetAlgebraMethod;
/** (#8126) The methods that create an iterator object, each named by its kind (`ITERATION_KINDS`). */
export type CollectionIterationKind = "entries" | "keys" | "values";

/**
 * (#7933) One keyed collection constructor (§24.1-24.4): its prototype's members, of which `native` have an algorithm
 * on the Prepared path, and whether its entries are keyed (`[key, value]`, a Map's) and its keys held weakly.
 */
export interface KeyedCollection {
  readonly name: "Map" | "Set" | "WeakMap" | "WeakSet";
  readonly keyed: boolean;
  readonly weak: boolean;
  readonly members: readonly Member[];
  readonly native: readonly CollectionMethod[];
  /** (#9201) The methods of the constructor itself, each with an algorithm. */
  readonly statics: readonly Member[];
  /** A member that is another member's function object (§24.2.3.8: `Set.prototype.keys` is `values`). */
  readonly aliases?: readonly (readonly [name: string, target: CollectionMethod])[];
}

/** (#8126) The members of `collection` that have an algorithm, by name: each native method, and an alias of one. */
export const nativeCollectionMembers = ({ native, aliases = [] }: KeyedCollection) => [
  ...native.map((name) => [name, name] as const),
  ...aliases.filter(([, target]) => native.includes(target)),
];

const LOOKUPS: readonly Member[] = [
  ["delete", 1],
  ["has", 1],
];
const ITERATION: readonly Member[] = [
  ["clear", 0],
  ["entries", 0],
  ["forEach", 1],
  ["values", 0],
];
const KEYED: readonly Member[] = [
  ["get", 1],
  ["getOrInsert", 2],
  ["getOrInsertComputed", 2],
  ["set", 2],
];
/** (#10737) The methods that work on the entry of one key, so that finding the method is much of their time. */
export const COLLECTION_KEY_METHODS: ReadonlySet<string> = new Set([
  "add",
  ...[...LOOKUPS, ...KEYED].map(([name]) => name),
]);
/** (#8407) The Set methods that take another set (§24.2.4), with their algorithms in `dynamic-set-algebra.ts`. */
export const SET_ALGEBRA_METHODS = [
  "difference",
  "intersection",
  "isDisjointFrom",
  "isSubsetOf",
  "isSupersetOf",
  "symmetricDifference",
  "union",
] as const;
export type SetAlgebraMethod = (typeof SET_ALGEBRA_METHODS)[number];
const SET_ALGEBRA = SET_ALGEBRA_METHODS.map((name): Member => [name, 1]);

/** (#9201) §24.1.2.1 Map.groupBy. */
export const MAP_GROUP_BY = "groupBy";

/** The collections in selector order: `js.object.create-collection`'s selector is a collection's index here. */
export const KEYED_COLLECTIONS: readonly KeyedCollection[] = Object.freeze([
  {
    name: "Map",
    keyed: true,
    weak: false,
    members: [...LOOKUPS, ...ITERATION, ...KEYED, ["keys", 0]],
    native: [
      "clear",
      "delete",
      "entries",
      "forEach",
      "get",
      "getOrInsert",
      "getOrInsertComputed",
      "has",
      "keys",
      "set",
      "values",
    ],
    statics: [[MAP_GROUP_BY, 2]],
  },
  {
    name: "Set",
    keyed: false,
    weak: false,
    members: [...LOOKUPS, ...ITERATION, ["add", 1], ...SET_ALGEBRA],
    native: ["add", "clear", "delete", "entries", "forEach", "has", "values", ...SET_ALGEBRA_METHODS],
    statics: [],
    aliases: [["keys", "values"]],
  },
  {
    name: "WeakMap",
    keyed: true,
    weak: true,
    members: [...LOOKUPS, ...KEYED],
    native: ["delete", "get", "getOrInsert", "getOrInsertComputed", "has", "set"],
    statics: [],
  },
  {
    name: "WeakSet",
    keyed: false,
    weak: true,
    members: [...LOOKUPS, ["add", 1]],
    native: ["add", "delete", "has"],
    statics: [],
  },
]);
export type KeyedCollectionName = KeyedCollection["name"];

/** The catalog id of the `size` getter of a collection that is not weak (§24.1.3.10, §24.2.3.9). */
export const collectionSizeGetterId = (name: KeyedCollectionName): string => `%get ${name}.prototype.size%`;
/** The collections that are not weak: those with a `size` getter. */
export const SIZED_COLLECTIONS: readonly KeyedCollection[] = Object.freeze(
  KEYED_COLLECTIONS.filter(({ weak }) => !weak),
);

/** What `js.object.collection-entry(collection, index, part)` reads of an entry. */
export const COLLECTION_ENTRY = { key: 0, value: 1 } as const;
