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
