// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) How long a local array is at least when a node is evaluated, and (#8666) how many elements it will surely get.
 *
 * The caller proves that only `push` and element stores change the array (so it never shrinks) and that no function
 * captures it. What ran before the node is then read off the blocks around it: a statement before it in one of them
 * ended normally, and each of its unconditional pushes added an element.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { forEachChild, ts } from "../../ts-api.js";
import { leastIterations, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";

export interface LocalArray {
  /** The declaration whose initializer allocates the array, empty. */
  readonly allocation: ts.VariableDeclaration;
  /** `expression` is the array. */
  readonly isReceiver: (expression: ts.Expression) => boolean;
}

export function leastLengthBefore(ctx: StaticIntegerRangeContext, array: LocalArray, node: ts.Node): number {
  const allocation = array.allocation.parent.parent;
  let length = 0;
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

/**
 * (#8666) How many elements the statements behind the allocation push. An operator that throws (`"p" in 5`) can still
 * keep them from it.
 */
export function surePushes(
  ctx: { readonly oracle: Pick<TypeOracle, "staticJsTypeOf" | "variableDeclarationOf"> },
  array: LocalArray,
): number {
  const allocation = array.allocation.parent.parent;
  if (!ts.isBlock(allocation.parent)) return 0;
  const { statements } = allocation.parent;
  const behind = statements.slice(statements.indexOf(allocation as ts.Statement) + 1);
  const leaving = behind.findIndex((statement) => mayLeave(ctx.oracle, statement));
  return leastPushes(ctx, array, leaving < 0 ? behind : behind.slice(0, leaving));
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
  const receiver = pushReceiver(expression);
  return receiver !== undefined && isReceiver(receiver);
}

function pushReceiver(node: ts.Node): ts.Expression | undefined {
  if (!ts.isCallExpression(node) || !ts.isPropertyAccessExpression(node.expression)) return undefined;
  return node.expression.name.text === "push" ? node.expression.expression : undefined;
}

/** What stands behind `node` may not run: `node` leaves the block, calls what may throw, or reads what may be missing. */
function mayLeave(oracle: Pick<TypeOracle, "staticJsTypeOf">, node: ts.Node): boolean {
  if (ts.isBreakOrContinueStatement(node) || ts.isReturnStatement(node) || ts.isThrowStatement(node)) return true;
  if (ts.isCallLikeExpression(node) && pushReceiver(node) === undefined) return true;
  if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
    const type = oracle.staticJsTypeOf(node.expression);
    if (type === "mixed" || type === "undefined") return true;
  }
  return !ts.isFunctionLike(node) && forEachChild(node, (child) => mayLeave(oracle, child)) === true;
}

/** A `break` or `continue` may skip the rest of an iteration, or the iterations after it. */
function leavesIteration(node: ts.Node): boolean {
  if (ts.isBreakOrContinueStatement(node)) return true;
  return !ts.isFunctionLike(node) && forEachChild(node, leavesIteration) === true;
}
