// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) How long a local array is at least when a node is evaluated.
 *
 * The caller proves that only `push` and element stores change the array (so it never shrinks) and that no function
 * captures it. What ran before the node is then read off the blocks around it: a statement before it in one of them
 * ended normally, and each of its unconditional pushes added an element.
 */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { leastIterations, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";

export interface LocalArray {
  /** The declaration whose initializer, an array literal without a spread, allocates the array. */
  readonly allocation: ts.VariableDeclaration;
  /** `expression` is the array. */
  readonly isReceiver: (expression: ts.Expression) => boolean;
}

export function leastLengthBefore(ctx: StaticIntegerRangeContext, array: LocalArray, node: ts.Node): number {
  const allocation = array.allocation.parent.parent;
  const literal = skipOuterExpressions(array.allocation.initializer!) as ts.ArrayLiteralExpression;
  let length = literal.elements.length;
  for (let at = node; !ts.isFunctionLike(at) && !ts.isSourceFile(at); at = at.parent) {
    if (!ts.isBlock(at.parent)) continue;
    const { statements } = at.parent;
    const before = statements.slice(0, statements.indexOf(at as ts.Statement));
    const allocated = before.findIndex((statement) => statement === allocation);
    length += leastPushes(ctx, array, before.slice(allocated + 1));
    if (allocated >= 0) return length;
  }
  // The allocation is not one of the statements that ran before: each evaluation of `node` may see another array.
  return 0;
}

function leastPushes(ctx: StaticIntegerRangeContext, array: LocalArray, statements: readonly ts.Statement[]): number {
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
  return (
    ts.isCallExpression(expression) &&
    ts.isPropertyAccessExpression(expression.expression) &&
    expression.expression.name.text === "push" &&
    isReceiver(expression.expression.expression)
  );
}

/** A `break` or `continue` may skip the rest of an iteration, or the iterations after it. */
function leavesIteration(node: ts.Node): boolean {
  if (ts.isBreakOrContinueStatement(node)) return true;
  return !ts.isFunctionLike(node) && forEachChild(node, leavesIteration) === true;
}
