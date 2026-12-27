// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What the checker's types say about strings, for the objects a program holds and the contracts of a for-in. */
import { ts } from "../../ts-api.js";
import type { ProgramLane } from "../objects/source-plain-objects.js";

/** (#8129) Whether `type` may be a string or a String object: string-like, the String interface, or a union with one. */
export const mayBeString = (type: ts.Type): boolean =>
  (type.flags & ts.TypeFlags.StringLike) !== 0 ||
  type.getSymbol()?.getName() === "String" ||
  (type.isUnion() && type.types.some(mayBeString));

const UNTYPED_OR_PRIMITIVE =
  ts.TypeFlags.Any | ts.TypeFlags.Unknown | ts.TypeFlags.NumberLike | ts.TypeFlags.BooleanLike;
/** Whether `type` may be a string, a number or a Boolean, or an object of one. An untyped value may be any of them. */
export const mayBePrimitive = (type: ts.Type): boolean =>
  (type.flags & UNTYPED_OR_PRIMITIVE) !== 0 || mayBeString(type) || (type.isUnion() && type.types.some(mayBePrimitive));

/** What `programObjects` asks `checker` about strings (`ProgramLane`). */
export const stringLane = (
  checker: ts.TypeChecker,
): Required<Pick<ProgramLane, "stringTyped" | "iteratesAsString">> => ({
  stringTyped: (node) => mayBeString(checker.getTypeAtLocation(node)),
  iteratesAsString(node) {
    if (ts.isArrayBindingPattern(node) && ofUntypedParameter(checker, node)) return true;
    const type = checker.getTypeAtLocation(node);
    return (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown)) !== 0 || mayBeString(type);
  },
});

/** Whether `pattern` takes apart a parameter that nothing types, whose type the checker makes up from the pattern. */
function ofUntypedParameter(checker: ts.TypeChecker, pattern: ts.ArrayBindingPattern): boolean {
  const { parent } = pattern;
  const owner = ts.isBindingElement(parent) ? ts.walkUpBindingElementsAndPatterns(parent) : parent;
  if (!ts.isParameter(owner) || owner.type !== undefined) return false;
  const { parent: fn } = owner;
  const contextual = ts.isArrowFunction(fn) || ts.isFunctionExpression(fn) ? checker.getContextualType(fn) : undefined;
  // An optional callback has a union with `undefined` as its type, which has no signatures of its own.
  return !contextual || !checker.getNonNullableType(contextual).getCallSignatures().length;
}
