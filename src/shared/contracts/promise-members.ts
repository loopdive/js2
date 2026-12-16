// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8040) §27.2: the Promise constructor (length 1) with its statics and Promise.prototype's methods, each with its
 * `length` and the abstract operations it performs, in the specification's order. The catalog's rows
 * (`native-realm-catalog.ts`, `familyRows`) read this one table. (#8071) `then` and `catch` have their algorithms
 * ({@link NATIVE_PROMISE_METHODS}); `finally`'s call is the realm's named run-time abort; the statics are not reachable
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

/** (#8071) The prototype methods the Prepared path answers (`dynamic-promise.ts`). */
export const NATIVE_PROMISE_METHODS = Object.freeze(["catch", "then"] as const);

/**
 * (#8071) The two anonymous built-ins behind every pair of resolving functions (§27.2.1.3): no property reaches them;
 * a resolve or reject function is a bound function of one over its promise and [[AlreadyResolved]] record.
 */
export const PROMISE_RESOLVING_FUNCTIONS = Object.freeze({
  resolve: "%PromiseResolveFunctions%",
  reject: "%PromiseRejectFunctions%",
} as const);

/** (#8071) [[PromiseState]] as the realm stores it, and the state a value that is no promise reads as. */
export const PROMISE_STATE = Object.freeze({ pending: 0, fulfilled: 1, rejected: 2, none: -1 } as const);
