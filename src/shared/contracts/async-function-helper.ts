// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8333) The front end's start of an async function on the Prepared lane (`async/generator-closures.ts`), expanded by
 * the Prepared legalization (`dynamic-async-functions.ts`): `IR_DYN_ASYNC_START(coroutine)` answers the function's
 * promise and runs its body, a suspended generator frame, up to its first `await`.
 */
export const IR_DYN_ASYNC_START = "__ir_dyn_async_start";

/** (#8421) `IR_DYN_ASYNC_REJECTED(error)`: the promise of an async function whose parameter binding threw `error`. */
export const IR_DYN_ASYNC_REJECTED = "__ir_dyn_async_rejected";

/**
 * (#8386) An async generator's: `IR_DYN_ASYNC_GENERATOR_START(function, coroutine)` answers the suspended async generator
 * object over its body's frame, `IR_DYN_ASYNC_GENERATOR_FUNCTION(function)` gives a new generator function object
 * the async family's intrinsics (`dynamic-async-generator-objects.ts`).
 */
export const IR_DYN_ASYNC_GENERATOR_START = "__ir_dyn_async_generator_start";
export const IR_DYN_ASYNC_GENERATOR_FUNCTION = "__ir_dyn_async_generator_function";

/** (#8368) `IR_DYN_ASYNC_FUNCTION(function)` gives a new async function object %AsyncFunction.prototype%. */
export const IR_DYN_ASYNC_FUNCTION = "__ir_dyn_async_function";

/**
 * (#8722) `IR_DYN_ASYNC_OUTCOME(promise)` ends a program whose entry module awaits, once no job is left: it throws the
 * reason of a rejected evaluation promise, which no code of the program can observe any more, and an Error for a promise
 * that is still pending, which no job is left to settle.
 */
export const IR_DYN_ASYNC_OUTCOME = "__ir_dyn_async_outcome";

/**
 * (#9209) `IR_DYN_PROMISE_FULFILL(promise, value)` and `IR_DYN_PROMISE_REJECT(promise, error)` settle a pending promise
 * the program's own machinery made: FulfillPromise and RejectPromise (§27.2.1.4, §27.2.1.7).
 * (#11120) `IR_DYN_PROMISE_REJECT_HANDLED` does the latter to a promise whose [[PromiseIsHandled]] is true.
 */
export const IR_DYN_PROMISE_FULFILL = "__ir_dyn_promise_fulfill";
export const IR_DYN_PROMISE_REJECT = "__ir_dyn_promise_reject";
export const IR_DYN_PROMISE_REJECT_HANDLED = "__ir_dyn_promise_reject_handled";
