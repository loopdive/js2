// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) How long a local array is at least when a node is evaluated, and (#8666) how many elements it will surely get.
 *
 * The caller proves that nothing takes an element away and that no function captures the array. What ran before the node
 * is then read off the blocks around it: a statement before it in one of them completed normally, and each of its
 * unconditional pushes added an element.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { leastIterations, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";
import { vectorMethodCall } from "./vector-methods.js";

export interface LocalArray {
  /** The declaration whose initializer, an array literal without a spread or a method's call, allocates the array. */
  readonly allocation: ts.VariableDeclaration;
  /** `expression` is the array. */
  readonly isReceiver: (expression: ts.Expression) => boolean;
}

export function leastLengthBefore(ctx: StaticIntegerRangeContext, array: LocalArray, node: ts.Node): number {
  const allocation = array.allocation.parent.parent;
  const allocated = skipOuterExpressions(array.allocation.initializer!);
  let length = ts.isArrayLiteralExpression(allocated) ? allocated.elements.length : 0;
  for (let at = node; !ts.isFunctionLike(at) && !ts.isSourceFile(at); at = at.parent) {
    if (!ts.isBlock(at.parent)) continue;
    const { statements } = at.parent;
    const before = statements.slice(0, statements.indexOf(at as ts.Statement));
    const allocatedAt = before.findIndex((statement) => statement === allocation);
    length += leastPushes(ctx, array, before.slice(allocatedAt + 1));
    if (allocatedAt >= 0) return length;
  }
  // The allocation is not one of the statements that ran before: each evaluation of `node` may see another array.
  return 0;
}

/** (#8666) How many elements the code behind the allocation pushes, up to the first that may not complete normally. */
export function surePushes(
  ctx: StaticIntegerRangeContext,
  array: LocalArray,
  completesNormally: (code: ts.Node) => boolean,
): number {
  const list = array.allocation.parent as ts.VariableDeclarationList;
  if (!ts.isBlock(list.parent.parent)) return 0;
  const { statements } = list.parent.parent;
  const behind = [
    ...list.declarations.slice(list.declarations.indexOf(array.allocation) + 1),
    ...statements.slice(statements.indexOf(list.parent as ts.Statement) + 1),
  ];
  const end = behind.findIndex((code) => !completesNormally(code));
  return leastPushes(ctx, array, end < 0 ? behind : behind.slice(0, end));
}

function leastPushes(ctx: StaticIntegerRangeContext, array: LocalArray, statements: readonly ts.Node[]): number {
  let pushes = 0;
  for (const statement of statements) {
    if (ts.isExpressionStatement(statement) && isPush(array, statement.expression)) pushes++;
    else if (ts.isBlock(statement)) pushes += leastPushes(ctx, array, statement.statements);
    else if (ts.isForStatement(statement) && !leavesIteration(statement.statement))
      pushes += leastIterations(ctx, statement) * leastPushes(ctx, array, [statement.statement]);
  }
  return pushes;
}

function isPush({ isReceiver }: LocalArray, expression: ts.Expression): boolean {
  const called = vectorMethodCall(expression);
  return called?.method.effect === "appends" && isReceiver(called.receiver);
}

/** A `break` or `continue` may skip the rest of an iteration, or the iterations after it. */
function leavesIteration(node: ts.Node): boolean {
  if (ts.isBreakOrContinueStatement(node)) return true;
  return !ts.isFunctionLike(node) && forEachChild(node, leavesIteration) === true;
}
