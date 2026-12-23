// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8040) §27.2: the Promise constructor (length 1) with its statics and Promise.prototype's methods, each with its
 * `length` and the abstract operations it performs, in the specification's order. The catalog's rows
 * (`native-realm-catalog.ts`, `familyRows`) read this one table. (#8071) `then` and `catch` have their algorithms
 * ({@link NATIVE_PROMISE_METHODS}), (#8096) `finally` too. (#8091) So do the statics of
 * {@link NATIVE_PROMISE_STATICS}; a call of any other is the realm's named run-time abort.
 */
import type { RealmMethod as Member } from "./realm-method.js";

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

/**
 * (#8071) The prototype methods the Prepared path answers (`dynamic-promise.ts`; (#8096)
 * `dynamic-promise-finally.ts`).
 */
export const NATIVE_PROMISE_METHODS = Object.freeze(["catch", "finally", "then"] as const);

/** (#8091) The statics the Prepared path answers (`dynamic-promise-statics.ts`), (#8096) `any` and (#8420) `try` too. */
export const NATIVE_PROMISE_STATICS = Object.freeze([
  "all",
  "allSettled",
  "any",
  "race",
  "reject",
  "resolve",
  "try",
] as const);

/**
 * (#8071) The anonymous built-ins §27.2 creates, each with its `length`: no property reaches them; each function the
 * realm creates of one is a bound function of it over that function's state. The resolving functions' (§27.2.1.3) is
 * the promise and its [[AlreadyResolved]] record; (#8091) GetCapabilitiesExecutor's (§27.2.1.5) the capability record
 * it fills; an element function's (§27.2.4.1.2, §27.2.4.2.2-3, (#8096) §27.2.4.3.2) its element record
 * (`dynamic-promise-statics.ts`); (#8096) `finally`'s closures' (§27.2.5.3 steps 6-7) its `onFinally` and
 * constructor, or the value they pass on.
 */
export const PROMISE_ABSTRACT_FUNCTIONS = Object.freeze({
  resolve: { id: "%PromiseResolveFunctions%", length: 1 },
  reject: { id: "%PromiseRejectFunctions%", length: 1 },
  executor: { id: "%GetCapabilitiesExecutorFunctions%", length: 2 },
  allResolveElement: { id: "%PromiseAllResolveElementFunctions%", length: 1 },
  allSettledResolveElement: { id: "%PromiseAllSettledResolveElementFunctions%", length: 1 },
  allSettledRejectElement: { id: "%PromiseAllSettledRejectElementFunctions%", length: 1 },
  anyRejectElement: { id: "%PromiseAnyRejectElementFunctions%", length: 1 },
  thenFinally: { id: "%PromiseThenFinallyFunctions%", length: 1 },
  catchFinally: { id: "%PromiseCatchFinallyFunctions%", length: 1 },
  valueThunk: { id: "%PromiseValueThunkFunctions%", length: 0 },
  thrower: { id: "%PromiseThrowerFunctions%", length: 0 },
} as const);
export type PromiseAbstractFunction = keyof typeof PROMISE_ABSTRACT_FUNCTIONS;

/**
 * (#8333) Await's closures (§27.7.5.3 steps 3-6), anonymous built-ins as {@link PROMISE_ABSTRACT_FUNCTIONS}: bound over
 * the coroutine they resume and its promise's resolving functions (`dynamic-async-functions.ts`). Rows of their own,
 * which only a program with an async function holds.
 */
export const AWAIT_FUNCTIONS = Object.freeze({
  awaitFulfilled: { id: "%AwaitFulfilledFunctions%", length: 1 },
  awaitRejected: { id: "%AwaitRejectedFunctions%", length: 1 },
} as const);
/**
 * (#8386) The drivers of an async generator's request queue (§27.6.3), anonymous built-ins as {@link AWAIT_FUNCTIONS}
 * over the generator's record (`dynamic-async-generators.ts`), which only a program with an async generator holds.
 */
export const ASYNC_GENERATOR_FUNCTIONS = Object.freeze({
  resume: { id: "%AsyncGeneratorResumeFunctions%", length: 1 },
  settle: { id: "%AsyncGeneratorSettleFunctions%", length: 1 },
  serve: { id: "%AsyncGeneratorServeFunctions%", length: 0 },
} as const);
/** An anonymous built-in the realm creates bound functions of. */
export type AbstractFunction =
  | (typeof PROMISE_ABSTRACT_FUNCTIONS)[PromiseAbstractFunction]
  | (typeof AWAIT_FUNCTIONS)[keyof typeof AWAIT_FUNCTIONS]
  | (typeof ASYNC_GENERATOR_FUNCTIONS)[keyof typeof ASYNC_GENERATOR_FUNCTIONS];

/** (#8071) [[PromiseState]] as the realm stores it, and the state a value that is no promise reads as. */
export const PROMISE_STATE = Object.freeze({ pending: 0, fulfilled: 1, rejected: 2, none: -1 } as const);
