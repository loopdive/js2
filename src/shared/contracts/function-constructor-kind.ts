// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7840) The constructor operand of `js.object.init-function`, the one table the IR (which picks a kind) and the
 * realm's body (which reads it) share. A function without [[Construct]] is `none`; a function declaration or
 * expression gets MakeConstructor's writable `prototype` (§10.2.5); a class's constructor gets a non-writable one
 * (§15.7.14 step 16); (#8038) a sync generator declaration gets its own `prototype` ({@link KIND_GENERATOR}).
 */
import { DESCRIPTOR_WORD } from "./descriptor-word.js";

/**
 * The bit of a kind that says its `prototype` is writable. It is the descriptor word's own `writable` bit, so the
 * realm's body ORs `kind & KIND_PROTOTYPE_WRITABLE` into the `prototype` descriptor as it is.
 */
export const KIND_PROTOTYPE_WRITABLE = DESCRIPTOR_WORD.writable;

/**
 * (#8038) The bit of a kind that says the function is a generator: no [[Construct]], a [[Prototype]] of
 * %GeneratorFunction.prototype%, and a writable `prototype` that inherits %GeneratorPrototype% and has no `constructor`
 * (§15.5.4 InstantiateGeneratorFunctionObject).
 */
export const KIND_GENERATOR = 4;

export const FUNCTION_CONSTRUCTOR_KIND = Object.freeze({
  none: 0,
  function: KIND_PROTOTYPE_WRITABLE,
  class: 2,
  generator: KIND_GENERATOR | KIND_PROTOTYPE_WRITABLE,
} as const);

export type FunctionConstructorKind = (typeof FUNCTION_CONSTRUCTOR_KIND)[keyof typeof FUNCTION_CONSTRUCTOR_KIND];
