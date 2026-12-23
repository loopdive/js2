// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { irIntrinsicFuncRef } from "./callable-bindings.js";

export const IR_CLOSURE_VECTOR_APPLY = "js.closure.apply-vector";
export const IR_CLOSURE_METHOD_PREFIX = "js.closure.call:";
export const IR_CLOSURE_UNDEFINED = "js.closure.undefined";
/** (#7354 C2) The receiver the dispatcher installed for the running call (`__current_this`): OrdinaryCallBindThis's input. */
export const IR_CLOSURE_RECEIVER = "js.closure.receiver";
/**
 * (#7562) The two halves of the dispatcher's count protocol (`__argc`, `__extra_args`) outside the dispatcher: the
 * entry read of a function that reads `arguments` (its `arguments.length`), and a direct call's publication of its
 * count (an i32 operand) with no extras. (#7717) A reader of a run-time position takes the extras whole first, as an
 * argument vector the built-in caller's `argument` reads.
 */
export const IR_CLOSURE_ARGUMENTS_LENGTH = "js.closure.arguments-length";
export const IR_CLOSURE_PUBLISH_ARGC = "js.closure.publish-argc";
export const IR_CLOSURE_ARGUMENT_EXTRA = "js.closure.argument-extra";
export const IR_CLOSURE_EXTRAS_VECTOR = "js.closure.extras-vector";
/**
 * (#7844) The new.target protocol: [[Construct]] records the callee and the effective newTarget,
 * and the entry of a callable that observes new.target takes the record (`take-new-target`, its own function object):
 * the saved newTarget where the callee is that function object, else `undefined`; the take always clears the record.
 */
export const IR_CLOSURE_PUBLISH_CONSTRUCT = "js.closure.publish-construct";
export const IR_CLOSURE_TAKE_NEW_TARGET = "js.closure.take-new-target";
/** (#8731) Whether `symbol` reads state the dispatcher left for the entry of the function it called. */
export const readsCallFrame = (symbol: string): boolean => CALL_FRAME_READS.has(symbol);
const CALL_FRAME_READS: ReadonlySet<string> = new Set([
  IR_CLOSURE_RECEIVER,
  IR_CLOSURE_ARGUMENTS_LENGTH,
  IR_CLOSURE_ARGUMENT_EXTRA,
  IR_CLOSURE_EXTRAS_VECTOR,
  IR_CLOSURE_TAKE_NEW_TARGET,
]);
const PUBLISH_EXTRAS_PREFIX = "js.closure.publish-extras:";
/**
 * (#7927) A new argument vector of the first `length` of N carriers (`js.closure.vector:N(length, …)`, all N where
 * `length` is larger): a site's own arguments, or (#7929) an entry's formals, as the vector the caller's callables read
 * and splice.
 */
const VECTOR_PREFIX = "js.closure.vector:";
/**
 * (#7557) The realm's built-in caller: module-init installs the program's caller closure (`realm-builtin-caller.ts`),
 * which the dispatcher's built-in arm calls with the built-in, its `this` and its arguments (an argument vector); the
 * caller reads argument `i` of that vector (`undefined` past its end) and its length.
 */
export const IR_CLOSURE_INSTALL_BUILTIN_CALLER = "js.closure.install-builtin-caller";
export const IR_CLOSURE_ARGUMENT = "js.closure.argument";
export const IR_CLOSURE_ARGUMENT_COUNT = "js.closure.argument-count";
/**
 * (#7560) What the caller's rungs for `call`, `apply`, `bind` and a bound function are written with:
 * Call(callee, this, vector) over an argument vector (a built-in callee comes back to the caller); a new vector of a
 * vector's elements from an index, followed by another's (null: none); a bound function of a target and its record
 * `[target, boundThis, ...boundArgs]`; a bound function's record (null for any other value); and
 * CreateListFromArrayLike's list of `count` elements of an object, each read by the caller itself (called with a null
 * callee, the object as `this` and the index).
 */
export const IR_CLOSURE_APPLY_ARGUMENTS = "js.closure.apply-arguments";
export const IR_CLOSURE_ARGUMENTS = "js.closure.arguments";
export const IR_CLOSURE_BIND = "js.closure.bind";
export const IR_CLOSURE_BOUND = "js.closure.bound";
export const IR_CLOSURE_ARGUMENT_LIST = "js.closure.argument-list";
const FIXED_KINDS = {
  [IR_CLOSURE_VECTOR_APPLY]: "apply-vector",
  [IR_CLOSURE_UNDEFINED]: "undefined",
  [IR_CLOSURE_RECEIVER]: "receiver",
  [IR_CLOSURE_ARGUMENTS_LENGTH]: "arguments-length",
  [IR_CLOSURE_PUBLISH_ARGC]: "publish-argc",
  [IR_CLOSURE_ARGUMENT_EXTRA]: "argument-extra",
  [IR_CLOSURE_EXTRAS_VECTOR]: "extras-vector",
  [IR_CLOSURE_PUBLISH_CONSTRUCT]: "publish-construct",
  [IR_CLOSURE_TAKE_NEW_TARGET]: "take-new-target",
  [IR_CLOSURE_INSTALL_BUILTIN_CALLER]: "install-builtin-caller",
  [IR_CLOSURE_ARGUMENT]: "argument",
  [IR_CLOSURE_ARGUMENT_COUNT]: "argument-count",
  [IR_CLOSURE_APPLY_ARGUMENTS]: "apply-arguments",
  [IR_CLOSURE_ARGUMENTS]: "arguments",
  [IR_CLOSURE_BIND]: "bind",
  [IR_CLOSURE_BOUND]: "bound",
  [IR_CLOSURE_ARGUMENT_LIST]: "argument-list",
} as const;
export type ClosureInvocationKind =
  | "method"
  | "publish-extras"
  | "vector"
  | (typeof FIXED_KINDS)[keyof typeof FIXED_KINDS];
export function irClosureMethodReference(arity: number) {
  if (!Number.isSafeInteger(arity) || arity < 0) throw new Error("invalid closure method arity");
  return irIntrinsicFuncRef(`${IR_CLOSURE_METHOD_PREFIX}${arity}`);
}
/** Which closure-invocation callable `symbol` names, if any: the one reading of the family's spellings. */
export function closureInvocationKind(symbol: string): ClosureInvocationKind | undefined {
  if (closureMethodArity(symbol) !== undefined) return "method";
  if (publishExtrasArity(symbol) !== undefined) return "publish-extras";
  if (closureVectorArity(symbol) !== undefined) return "vector";
  return Object.hasOwn(FIXED_KINDS, symbol) ? FIXED_KINDS[symbol as keyof typeof FIXED_KINDS] : undefined;
}
export function closureMethodArity(symbol: string): number | undefined {
  return taggedArity(symbol, IR_CLOSURE_METHOD_PREFIX);
}

export function irPublishExtrasReference(arity: number) {
  if (!Number.isSafeInteger(arity) || arity <= 0) throw new Error("invalid direct-call extras arity");
  return irIntrinsicFuncRef(`${PUBLISH_EXTRAS_PREFIX}${arity}`);
}

export function publishExtrasArity(symbol: string): number | undefined {
  const arity = taggedArity(symbol, PUBLISH_EXTRAS_PREFIX);
  return arity === 0 ? undefined : arity;
}

export function irClosureVectorReference(arity: number) {
  if (!Number.isSafeInteger(arity) || arity <= 0) throw new Error("invalid argument vector arity");
  return irIntrinsicFuncRef(`${VECTOR_PREFIX}${arity}`);
}

export function closureVectorArity(symbol: string): number | undefined {
  const arity = taggedArity(symbol, VECTOR_PREFIX);
  return arity === 0 ? undefined : arity;
}

export function taggedArity(symbol: string, prefix: string): number | undefined {
  if (!symbol.startsWith(prefix)) return undefined;
  const suffix = symbol.slice(prefix.length);
  const value = Number(suffix);
  return Number.isSafeInteger(value) && value >= 0 && String(value) === suffix ? value : undefined;
}
