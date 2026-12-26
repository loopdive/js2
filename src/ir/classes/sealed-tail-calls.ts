// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9591) §15.10: strict code gives up its frame for a call that it returns. That works from one body for direct calls
 * to another, which give their results in the same form. A function without such a body gives its result in a form of
 * its own, and changing it needs the frame. So a function that ends in the call of one keeps its ordinary body.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import { steadyObject } from "../analysis/object-flow/steady.js";
import { hasTailCall, isReturnedCall } from "../functions/function-returns.js";
import { type CodeFacts, codeOf, hasPlainBody, ownNodesOf, type SealedFunction } from "./sealed-callables.js";

/** Whether every function that strict code reaches from `made` by returned calls of names has a body for direct calls. */
export function tailCallsStayDirect(known: KnownTypes, code: CodeFacts): (made: AbstractObject) => boolean {
  const isStrict = (fn: ts.Node): boolean => known.flow.isStrict(fn);
  const direct = new Set<AbstractObject>();

  /** The functions that `made` returns calls of, or undefined where one of the calls is no direct one. */
  const calledLast = (made: AbstractObject): readonly AbstractObject[] | undefined => {
    const fn = codeOf(made.origin.at as ts.Node) as SealedFunction;
    if (!hasTailCall(fn, isStrict(fn))) return [];
    const called: AbstractObject[] = [];
    for (const call of ownNodesOf(fn.body, api.isCallExpression) as ts.CallExpression[]) {
      const callee = skipOuterExpressions(call.expression);
      const next = isReturnedCall(call) && api.isIdentifier(callee) ? steadyObject(callee, known) : undefined;
      if (!next || next.isBuiltIn) continue;
      if (call.questionDotToken || call.arguments.some(api.isSpreadElement) || !hasPlainBody(next, known, code))
        return undefined;
      called.push(next);
    }
    return called;
  };
  return (made) => {
    const reached = new Set([made]);
    for (const each of reached) {
      if (direct.has(each)) continue;
      const called = calledLast(each);
      if (!called) return false;
      for (const next of called) reached.add(next);
    }
    for (const each of reached) direct.add(each);
    return true;
  };
}
