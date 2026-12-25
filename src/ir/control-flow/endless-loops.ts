// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { jumpsTo } from "./jumps.js";

/**
 * (#5165) A loop that never completes normally: its condition is absent or `true`, and no `break` leaves it. What follows
 * it cannot run, so a function that ends in it has no implicit return, and the builder ends the block with `unreachable`.
 * The builder has no labeled statement at the end of a function, so a loop with a label is not one of them.
 */
export function neverCompletes(statement: ts.Statement): boolean {
  if (!ts.isForStatement(statement) && !ts.isWhileStatement(statement) && !ts.isDoStatement(statement)) return false;
  const condition = ts.isForStatement(statement) ? statement.condition : statement.expression;
  if (condition !== undefined && condition.kind !== ts.SyntaxKind.TrueKeyword) return false;
  return jumpsTo(statement, ts.SyntaxKind.BreakStatement).length === 0;
}
