// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8591) The front end's steps of a scope with `using` declarations on the Prepared lane (`dynamic-disposal.ts`),
 * expanded by the Prepared legalization (`dynamic-dispose.ts`). Each takes the scope's resources first:
 * AddDisposableResource of a value, which answers the resources with it, and DisposeResources of a normal completion
 * and of a throw one, which answers the error to throw.
 */
export const IR_DYN_RESOURCE_ADD = "__ir_dyn_resource_add";
export const IR_DYN_RESOURCES_DISPOSE = "__ir_dyn_resources_dispose";
export const IR_DYN_RESOURCES_DISPOSE_THROW = "__ir_dyn_resources_dispose_throw";

/**
 * (#8973) The further steps of a scope with an `await using`, whose frame disposes the resources itself, awaiting between
 * the calls (`async/async-disposal.ts`): AddDisposableResource(value, async-dispose), and the SuppressedError of an error
 * and the one pending before it.
 */
export const IR_DYN_ASYNC_RESOURCE_ADD = "__ir_dyn_async_resource_add";
export const IR_DYN_SUPPRESSED_ERROR = "__ir_dyn_suppressed_error";

/** (#8898) AsyncDisposableStack.prototype.disposeAsync's coroutine, from the resources it disposes. */
export const IR_DYN_DISPOSE_ASYNC = "__ir_dyn_dispose_async";

/**
 * Where the argument vector of a resource holds what. A sync one holds its method's arguments after `previous`; only a
 * `DisposableStack`'s has any. An async one is `null` at `awaits`, and its arguments follow `drops`, which is `null` but where the method is a
 * `@@dispose` that stands in for a missing `@@asyncDispose`, whose answer is dropped (GetDisposeMethod). `method` is
 * `null` where an `await using` found `null` or `undefined`.
 */
export const RESOURCE = {
  method: 0,
  self: 1,
  previous: 2,
  arguments: 3,
  awaits: 3,
  drops: 4,
  asyncArguments: 5,
} as const;
