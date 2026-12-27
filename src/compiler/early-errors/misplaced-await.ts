// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isFunctionScopeBoundary } from "../../shared/var-scopes.js";
import { ts } from "../../ts-api.js";
import type { EarlyErrorContext } from "./context.js";
import {
  isInsideAsyncFunction,
  isInsideClassStaticBlock,
  isInsideFieldInitializer,
  isInsideFunction,
  isInsideNestedFunction,
  outsideElementNames,
} from "./predicates.js";

/** Whether `node` is code of an async function or a class static block, where `await` is no identifier. */
export function reservesAwait(node: ts.Node): boolean {
  const site = outsideElementNames(node);
  return isInsideAsyncFunction(site) || isInsideClassStaticBlock(site);
}

/** Whether `node` is code of the value that a class gives a field, which runs as a method that is not async. */
function isInFieldValue(node: ts.Node): boolean {
  let child = node;
  while (child.parent && !isFunctionScopeBoundary(child.parent)) {
    if (ts.isPropertyDeclaration(child.parent) && child.parent.initializer === child) return true;
    child = child.parent;
  }
  return false;
}

/**
 * Reports `node`, an AwaitExpression or (#8973) an `await using` list, where the grammar has no [+Await]: anywhere in a
 * class static block (ContainsAwait, §15.7.1) or the value of a field, and in a function that is not async.
 *
 * Without a module goal, one function around `node` may be the `export function test() { … }` that the test262 runner
 * wraps module code in, so only a function nested in another counts. (#6491) Under a module goal no wrapper is in play.
 */
export function refuseMisplacedAwait(ctx: EarlyErrorContext, node: ts.Node, what: string): void {
  const site = outsideElementNames(node);
  if (isInsideClassStaticBlock(site)) {
    ctx.addError(node, `${what} is not allowed in class static initialization blocks`);
    return;
  }
  if (isInFieldValue(site)) {
    ctx.addError(node, `${what} is not allowed in the value of a class field`);
    return;
  }
  const insideFunction = ctx.moduleGoal ? isInsideFunction(site) : isInsideNestedFunction(site);
  if ((insideFunction || isInsideFieldInitializer(site)) && !isInsideAsyncFunction(site)) {
    ctx.addError(node, `${what} is only allowed in async functions`);
  }
}
