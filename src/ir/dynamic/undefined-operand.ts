// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#10088) Which operands of `=== undefined` may be `undefined` although their lowered kind has no such value. */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import type { SealedSites } from "../classes/sealed-instances.js";
import { type LaneResolver, onPreparedDynamicLane } from "../functions/function-object-lowering.js";

interface UndefinedOperandContext {
  readonly resolver?: NonNullable<LaneResolver> & { readonly sealedSites?: Pick<SealedSites, "primitiveOf"> };
  readonly checker?: ts.TypeChecker;
}

/**
 * Whether `operand` may be `undefined` though it was lowered to a kind that has none: `void x` is the f64 NaN.
 * On the Prepared lane a name does not: the provenance (`bindingCarries`) puts one that may hold `undefined` in the
 * carrier. It knows the only call `f(1)` of `function f(x) { return x === undefined }`, where the checker says `any`.
 */
export function mayStandForUndefined(operand: ts.Expression, cx: UndefinedOperandContext): boolean {
  if (cx.resolver?.sealedSites?.primitiveOf(operand)) return false; // (#9045) the facts of the whole program prove it
  if (onPreparedDynamicLane(cx.resolver) && ts.isIdentifier(skipOuterExpressions(operand))) return false;
  if (!cx.checker) return true;
  const type = cx.checker.getTypeAtLocation(operand);
  const undefinedLike = ts.TypeFlags.Undefined | ts.TypeFlags.Void | ts.TypeFlags.Any | ts.TypeFlags.Unknown;
  return (type.isUnion() ? type.types : [type]).some((member) => (member.flags & undefinedLike) !== 0);
}
