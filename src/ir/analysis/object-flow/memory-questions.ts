// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#10800) What code asks of a typed array besides its numbers and its length, and memory of numbers can answer: whether it
// is an array, which constructor made it, and a list of its elements.
import type ts from "typescript";
import { isDeleteOperand, isStoreTarget } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { askedForArray, isCallee } from "./array-uses.js";
import type { KnownTypes } from "./known-types.js";
import { onlyBuiltIn, spelledBuiltIn } from "./only-built-in.js";

export interface Listing {
  readonly array: ts.Expression;
  /** The function of the language that reads the array. */
  readonly by: "Array.from" | "Array.prototype.slice";
}

/** `Array.from(array)` or `Array.prototype.slice.call(array)`. */
export function listingAt(call: ts.CallExpression, known: KnownTypes): Listing | undefined {
  const [array, ...others] = call.arguments;
  if (!array || others.length > 0 || api.isSpreadElement(array) || api.isOptionalChain(call)) return undefined;
  const { expression: callee } = call;
  if (spelledBuiltIn(callee, known) === "Array.from") return { array, by: "Array.from" };
  const isSlice =
    api.isPropertyAccessExpression(callee) &&
    onlyBuiltIn(known.expression(callee)) === "Function.prototype.call" &&
    spelledBuiltIn(callee.expression, known) === "Array.prototype.slice";
  return isSlice ? { array, by: "Array.prototype.slice" } : undefined;
}

export type MemoryQuestion = "isArray" | "constructor" | "list";

/** What the code around `array` asks of it. */
export function questionOf(array: ts.Expression, known: KnownTypes): MemoryQuestion | undefined {
  const { parent } = array;
  if (api.isCallExpression(parent)) {
    if (askedForArray(parent, known) === array) return "isArray";
    return listingAt(parent, known)?.array === array ? "list" : undefined;
  }
  const isConstructor =
    api.isPropertyAccessExpression(parent) &&
    parent.name.text === "constructor" &&
    !(api.isOptionalChain(parent) || isCallee(parent) || isStoreTarget(parent) || isDeleteOperand(parent));
  return isConstructor ? "constructor" : undefined;
}
