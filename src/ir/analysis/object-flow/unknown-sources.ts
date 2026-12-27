// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9864) Where a value of which nothing is known comes from. The flow names the last place that opened it, such as a
// property of an unknown object. This goes on to where that object came from.
import type ts from "typescript";
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts as api } from "../../../ts-api.js";
import { everyReturn } from "../../../shared/function-returns.js";
import { type Known, type Open, Reason } from "./known.js";
import type { KnownTypes } from "./known-types.js";

export interface UnknownSource extends Open {
  /** The expressions on the way to it, the last one closest to where the value comes from. */
  readonly path: readonly ts.Expression[];
}

/** The call of the built-in that starts with `name`, such as `JSON` in `JSON.parse(text)`. */
function callOfBuiltIn(name: ts.Node): ts.CallExpression | ts.NewExpression | undefined {
  let callee = name;
  while (api.isPropertyAccessExpression(callee.parent) && callee.parent.expression === callee) callee = callee.parent;
  const { parent } = callee;
  const isCall = api.isCallExpression(parent) || api.isNewExpression(parent);
  return isCall && parent.expression === callee ? parent : undefined;
}

/**
 * Why `node` is unknown. A built-in that other code may have replaced is taken for the built-in: the author has not done
 * it, and the compiler tests for it once. So its answer is unknown only where the built-in itself can answer anything.
 */
function openOf(node: ts.Expression, known: KnownTypes): Known["open"] {
  const { open } = known.expression(node);
  if (open?.reason !== Reason.writtenGlobal) return open;
  const call = callOfBuiltIn(open.at);
  const isPartOfCallee = call && node.pos >= call.expression.pos && node.end <= call.expression.end;
  if (!call || isPartOfCallee || known.expression(call).types.size > 0) return undefined;
  return { ...open, at: call };
}

/** The unknown value that the async function `fn` answers with, where the flow names the function itself. */
function answerOf(fn: ts.Node, known: KnownTypes): ts.Expression | undefined {
  if (!api.isFunctionLike(fn) || !("body" in fn) || !fn.body) return undefined;
  const { body } = fn;
  const answers: ts.Expression[] = [];
  if (api.isBlock(body)) everyReturn(body, (value) => value === undefined || answers.push(value) > 0);
  else answers.push(body);
  return answers.find((value) => openOf(value, known) !== undefined);
}

/** The expression that made `node` unknown, if one of those it is made of did. */
function cause(node: ts.Expression, known: KnownTypes): ts.Expression | undefined {
  const isUnknown = (part: ts.Expression): boolean => openOf(part, known) !== undefined;
  if (api.isIdentifier(node)) {
    const declaration = known.declarationOf(node);
    if (!declaration || !api.isVariableDeclaration(declaration)) return undefined;
    const loop = declaration.parent.parent;
    const value = api.isForOfStatement(loop) ? loop.expression : declaration.initializer;
    return value && isUnknown(value) ? value : undefined;
  }
  if (api.isCallExpression(node) || api.isNewExpression(node)) {
    const callee = skipOuterExpressions(node.expression);
    const isMethod = api.isPropertyAccessExpression(callee) || api.isElementAccessExpression(callee);
    return isMethod && isUnknown(callee.expression) ? callee.expression : isUnknown(callee) ? callee : undefined;
  }
  if (api.isPropertyAccessExpression(node) || api.isElementAccessExpression(node) || api.isAwaitExpression(node))
    return isUnknown(node.expression) ? node.expression : undefined;
  if (api.isBinaryExpression(node)) return [node.left, node.right].find(isUnknown);
  if (api.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse].find(isUnknown);
  return undefined;
}

/** Undefined for an expression whose types are known. */
export function unknownSource(expression: ts.Expression, known: KnownTypes): UnknownSource | undefined {
  const path = new Set<ts.Expression>();
  let source: Known["open"];
  for (let next: ts.Expression | undefined = expression; next; ) {
    const met: ts.Expression = skipOuterExpressions(next);
    const open = openOf(met, known);
    if (!open || path.has(met)) break;
    path.add(met);
    source = open;
    next = cause(met, known) ?? answerOf(open.at, known) ?? (api.isExpression(open.at) ? open.at : undefined);
  }
  return source && { ...source, path: [...path] };
}
