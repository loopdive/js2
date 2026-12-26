// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8666, #9238) How many elements a local array that no function captures surely gets. */
import { forEachChild, ts } from "../../ts-api.js";
import { leastIterations, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";
import { vectorMethodCall } from "./vector-methods.js";

export interface LocalArray {
  /** The declaration whose initializer, an array literal without a spread or a method's call, allocates the array. */
  readonly allocation: ts.VariableDeclaration;
  /** `expression` is the array. */
  readonly isReceiver: (expression: ts.Expression) => boolean;
}

/** How many elements the code behind the allocation pushes, up to the first that may not complete normally. */
export function surePushes(
  ctx: StaticIntegerRangeContext,
  array: LocalArray,
  completesNormally: (code: ts.Node) => boolean,
): number {
  const behind = codeBehind(array.allocation);
  const end = behind.findIndex((code) => !completesNormally(code));
  return leastPushes(ctx, array, end < 0 ? behind : behind.slice(0, end));
}

/** The declarations and statements that run after `variable` gets its first value, up to the end of its block. */
export function codeBehind(variable: ts.VariableDeclaration): readonly ts.Node[] {
  const list = variable.parent as ts.VariableDeclarationList;
  if (!ts.isBlock(list.parent.parent)) return [];
  const { statements } = list.parent.parent;
  return [
    ...list.declarations.slice(list.declarations.indexOf(variable) + 1),
    ...statements.slice(statements.indexOf(list.parent as ts.Statement) + 1),
  ];
}

/** How many elements `statements` push if all of them complete normally. */
export function leastPushes(
  ctx: StaticIntegerRangeContext,
  array: Pick<LocalArray, "isReceiver">,
  statements: readonly ts.Node[],
): number {
  let pushes = 0;
  for (const statement of statements) {
    if (ts.isExpressionStatement(statement) && isPush(array, statement.expression)) pushes++;
    else if (ts.isBlock(statement)) pushes += leastPushes(ctx, array, statement.statements);
    else if (ts.isForStatement(statement) && !leavesIteration(statement.statement))
      pushes += leastIterations(ctx, statement) * leastPushes(ctx, array, [statement.statement]);
  }
  return pushes;
}

function isPush({ isReceiver }: Pick<LocalArray, "isReceiver">, expression: ts.Expression): boolean {
  const called = vectorMethodCall(expression);
  return called?.method.effect === "appends" && isReceiver(called.receiver);
}

/** A `break` or `continue` may skip the rest of an iteration, or the iterations after it. */
function leavesIteration(node: ts.Node): boolean {
  if (ts.isBreakOrContinueStatement(node)) return true;
  return !ts.isFunctionLike(node) && forEachChild(node, leavesIteration) === true;
}
