// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8040) §27.2: the Promise constructor (length 1) with its statics and Promise.prototype's methods, each with its
 * `length` and the abstract operations it performs, in the specification's order. The catalog's rows
 * (`native-realm-catalog.ts`, `familyRows`) read this one table. No member has an algorithm on the Prepared path yet:
 * a prototype method is a function object whose call is the realm's named run-time abort; the statics are not reachable
 * as values yet (the constructor row holds no static).
 */
type Member = readonly [name: string, length: number, requires: readonly string[]];

const CAPABILITY = ["NewPromiseCapability", "Call"];
const COMBINATOR = [...CAPABILITY, "GetPromiseResolve", "GetIterator", "IteratorStep", "Invoke"];

const STATICS: readonly Member[] = [
  ["all", 1, COMBINATOR],
  ["allSettled", 1, COMBINATOR],
  ["any", 1, [...COMBINATOR, "AggregateError"]],
  ["race", 1, COMBINATOR],
  ["reject", 1, CAPABILITY],
  ["resolve", 1, ["PromiseResolve"]],
  ["try", 1, CAPABILITY],
  ["withResolvers", 0, ["NewPromiseCapability"]],
];

const METHODS: readonly Member[] = [
  ["catch", 1, ["Invoke"]],
  ["finally", 1, ["SpeciesConstructor", "Invoke"]],
  ["then", 2, ["IsPromise", "SpeciesConstructor", "NewPromiseCapability", "PerformPromiseThen"]],
];

/** The family's catalog arguments: name, `length`, the constructor's requirements (§27.2.3.1), statics, methods. */
export const PROMISE_FAMILY = Object.freeze([
  "Promise",
  1,
  ["IsCallable", "OrdinaryCreateFromConstructor", "CreateResolvingFunctions"],
  STATICS,
  METHODS,
] as const);
