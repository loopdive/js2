// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import type { ts } from "../../ts-api.js";
import type { EarlyErrorContext } from "./context.js";
import {
  isInsideAnyFunction,
  isInsideAsyncFunction,
  isInsideClassStaticBlock,
  isInsideNestedFunction,
} from "./predicates.js";

/**
 * Reports `node`, an AwaitExpression or (#8973) an `await using` list, where the grammar has no [+Await]: anywhere in a
 * class static block (ContainsAwait, §15.7.1), and in a function that is not async.
 *
 * Without a module goal, one function around `node` may be the `export function test() { … }` that the test262 runner
 * wraps module code in, so only a function nested in another counts. (#6491) Under a module goal no wrapper is in play.
 */
export function refuseMisplacedAwait(ctx: EarlyErrorContext, node: ts.Node, what: string): void {
  if (isInsideClassStaticBlock(node)) {
    ctx.addError(node, `${what} is not allowed in class static initialization blocks`);
    return;
  }
  const insideFunction = ctx.moduleGoal ? isInsideAnyFunction(node) : isInsideNestedFunction(node);
  if (insideFunction && !isInsideAsyncFunction(node)) {
    ctx.addError(node, `${what} is only allowed in async functions`);
  }
}
