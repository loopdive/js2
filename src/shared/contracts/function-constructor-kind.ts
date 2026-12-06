// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7840) The constructor operand of `js.object.init-function`, the one table the IR (which picks a kind) and the
 * realm's body (which reads it) share. A function without [[Construct]] is `none`; a function declaration or
 * expression gets MakeConstructor's writable `prototype` (§10.2.5); a class's constructor gets a non-writable one
 * (§15.7.14 step 16). Bit 0 of a kind is that `prototype`'s [[Writable]], the descriptor bit the body copies.
 */
export const FUNCTION_CONSTRUCTOR_KIND = Object.freeze({ none: 0, function: 1, class: 2 } as const);

export type FunctionConstructorKind = (typeof FUNCTION_CONSTRUCTOR_KIND)[keyof typeof FUNCTION_CONSTRUCTOR_KIND];
