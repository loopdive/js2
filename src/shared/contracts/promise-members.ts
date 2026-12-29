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
const KEYED = [...CAPABILITY, "GetPromiseResolve", "OwnPropertyKeys", "GetOwnProperty", "Get", "Invoke"];

const STATICS: readonly Member[] = [
  ["all", 1, COMBINATOR],
  ["allSettled", 1, COMBINATOR],
  ["any", 1, [...COMBINATOR, "AggregateError"]],
  ["race", 1, COMBINATOR],
  ["reject", 1, CAPABILITY],
  ["resolve", 1, ["PromiseResolve"]],
  ["try", 1, CAPABILITY],
  ["withResolvers", 0, ["NewPromiseCapability"]],
  ["allKeyed", 1, KEYED],
  ["allSettledKeyed", 1, KEYED],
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

/**
 * (#8091) The statics the Prepared path answers (`dynamic-promise-statics.ts`), (#8096) `any`, (#8420) `try`, (#8586)
 * `withResolvers` and the await-dictionary proposal's `allKeyed` and `allSettledKeyed` too.
 */
export const NATIVE_PROMISE_STATICS = Object.freeze([
  "all",
  "allKeyed",
  "allSettled",
  "allSettledKeyed",
  "any",
  "race",
  "reject",
  "resolve",
  "try",
  "withResolvers",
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
/** The combinators over an iterable (§27.2.4.1-3, §27.2.4.5). */
export const ITERATING_COMBINATORS = Object.freeze(["all", "allSettled", "any", "race"] as const);
/** The await-dictionary proposal's combinators over an object's own properties. */
export const KEYED_COMBINATORS = Object.freeze(["allKeyed", "allSettledKeyed"] as const);
/**
 * (#8586) Their element functions (PerformPromiseAllKeyed's closures), as {@link PROMISE_ABSTRACT_FUNCTIONS}'. Rows of
 * their own, which only a program that names one of {@link KEYED_COMBINATORS} holds.
 */
export const KEYED_ELEMENT_FUNCTIONS = Object.freeze({
  allKeyedResolveElement: { id: "%PromiseAllKeyedResolveElementFunctions%", length: 1 },
  allSettledKeyedResolveElement: { id: "%PromiseAllSettledKeyedResolveElementFunctions%", length: 1 },
  allSettledKeyedRejectElement: { id: "%PromiseAllSettledKeyedRejectElementFunctions%", length: 1 },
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
  | (typeof KEYED_ELEMENT_FUNCTIONS)[keyof typeof KEYED_ELEMENT_FUNCTIONS]
  | (typeof ASYNC_GENERATOR_FUNCTIONS)[keyof typeof ASYNC_GENERATOR_FUNCTIONS];

/** (#8071) [[PromiseState]] as the realm stores it, and the state a value that is no promise reads as. */
export const PROMISE_STATE = Object.freeze({ pending: 0, fulfilled: 1, rejected: 2, none: -1 } as const);

/**
 * (#9327) js2's own function that sets the watcher of rejections for the code around a program: Node's
 * `unhandledRejection` needs it. A name no program binds.
 */
export const TRACK_REJECTIONS_ENTRY = "__js2wasm_track_rejections";
/** The realm's init, before, after and settled functions, in that order. */
export const PROMISE_HOOKS_ENTRY = "__js2wasm_promise_hooks";

/**
 * (#9540) js2's own function that sets the async context of the running code and answers the one before: Node's
 * `AsyncLocalStorage` needs it. A job runs in the context that its `then` or `await` ran in. A name no program binds.
 */
export const ASYNC_CONTEXT_ENTRY = "__js2wasm_async_context";
