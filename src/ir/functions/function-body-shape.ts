// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { isAsyncFunction } from "../async/generator-selection.js";
import { neverCompletes } from "../control-flow/endless-loops.js";
import { everyReturn, someReturnedValue, statementsThroughReturn } from "./function-returns.js";

/**
 * (#7106 S1b) Does control always leave `body` through a `return` / `throw`?
 * `thenArmTerminates` covers return / throw / block / if-else; a tail
 * `switch`, `try` or endless loop terminates by its own all-paths analysis (the SAME
 * helpers the tail arms use), so a function ending in `try { return … }
 * catch (e) { throw e; }` is not mistaken for a fall-out.
 */
export function functionBodyAlwaysTerminates(body: ts.Block): boolean {
  const last = statementsThroughReturn(body.statements).at(-1);
  if (last === undefined) return false;
  if (ts.isSwitchStatement(last)) return switchAllPathsTerminate(last);
  if (ts.isTryStatement(last)) return tryAllPathsTerminate(last);
  return thenArmTerminates(last) || neverCompletes(last);
}

/** (#8968) The expressions a call of `fn` may answer; `undefined` where it may end without one, or answers an object of its own. */
export function returnedExpressions(fn: ts.FunctionLikeDeclaration): readonly ts.Expression[] | undefined {
  if (!fn.body || fn.asteriskToken || isAsyncFunction(fn)) return undefined;
  if (!ts.isBlock(fn.body)) return [fn.body];
  const values: ts.Expression[] = [];
  const alwaysAnswers =
    functionBodyAlwaysTerminates(fn.body) &&
    everyReturn(fn.body, (returned) => returned !== undefined && values.push(returned) > 0);
  return alwaysAnswers ? values : undefined;
}

/**
 * True when `body` contains a `return <expr>` outside nested function-likes.
 * Shared with the override-map builder so the selector's void verdict and the
 * registered IR signature agree (both mirror legacy's no-result registration).
 */
export function irFunctionBodyReturnsValue(body: ts.Block): boolean {
  return someReturnedValue(body, () => true);
}

// ---------------------------------------------------------------------------
// Shape check
// ---------------------------------------------------------------------------

/**
 * Does `stmt` unconditionally terminate its control flow (return / throw, or a
 * block / if-else whose every path does)? The selector and the builder both ask
 * this one definition which non-tail `if (cond) <then>; <rest>` shapes are
 * early-return rewrites: the reinterpretation `if (cond) <then> else { <rest> }`
 * is only sound when the then-arm terminates, otherwise `<rest>` must still run
 * after a true-branch side effect (#1979). Under #2138 IR-first a disagreement
 * would be a live `unreachable` trap, not a silent demote.
 */
export function thenArmTerminates(stmt: ts.Statement): boolean {
  if (ts.isReturnStatement(stmt) || ts.isThrowStatement(stmt)) {
    return true;
  }
  if (ts.isBlock(stmt)) {
    const last = stmt.statements[stmt.statements.length - 1];
    return last !== undefined && thenArmTerminates(last);
  }
  if (ts.isIfStatement(stmt)) {
    // An `if` terminates only when it has an else and BOTH arms terminate.
    return (
      stmt.elseStatement !== undefined && thenArmTerminates(stmt.thenStatement) && thenArmTerminates(stmt.elseStatement)
    );
  }
  return false;
}

/** A terminal finally can replace the completion from either protected arm. */
export function tryAllPathsTerminate(stmt: ts.TryStatement): boolean {
  const cleanup = stmt.finallyBlock?.statements;
  if (cleanup?.length === 1 && (ts.isReturnStatement(cleanup[0]!) || ts.isThrowStatement(cleanup[0]!))) return true;
  if (!blockLastStatementTerminates(stmt.tryBlock)) return false;
  if (stmt.catchClause && !blockLastStatementTerminates(stmt.catchClause.block)) return false;
  return true;
}

function blockLastStatementTerminates(block: ts.Block): boolean {
  const last = block.statements[block.statements.length - 1];
  return last !== undefined && thenArmTerminates(last);
}

/**
 * #2952 slice 6a — does EVERY path through `stmt` leave the function
 * (return / throw), so that nothing falls out of the switch into the
 * function's (absent) implicit return?
 *
 * Two obligations, both of which the §14.12 fallthrough semantics make
 * necessary:
 *   1. **Coverage** — a `default` clause must exist; without one the
 *      no-match path branches past the whole ladder.
 *   2. **Per-clause termination** — a clause body either terminates (its
 *      last statement is a `return`/`throw`, or an if/else whose arms both
 *      do — reused verbatim from `thenArmTerminates`, the same helper the
 *      early-return rewrite uses) or is EMPTY, in which case it falls
 *      through to the next clause and that clause carries the obligation.
 *      The LAST clause therefore may not be empty, and no clause may hold
 *      a `break` of this switch anywhere: it exits the switch, which is
 *      exactly the fall-out this analysis rejects.
 */
export function switchAllPathsTerminate(stmt: ts.SwitchStatement): boolean {
  const clauses = stmt.caseBlock.clauses;
  if (clauses.length === 0) return false; // `switch (x) {}` — pure fall-out
  if (!clauses.some((clause) => ts.isDefaultClause(clause))) return false;
  if (clauses.some((clause) => clause.statements.some(breaksOut))) return false;
  for (let i = 0; i < clauses.length; i++) {
    const body = clauses[i]!.statements;
    if (body.length === 0) {
      // Empty clause: falls through to clause i+1. The last clause has no
      // successor, so an empty one falls out of the switch.
      if (i === clauses.length - 1) return false;
      continue;
    }
    if (!thenArmTerminates(body[body.length - 1]!)) return false;
  }
  return true;
}

/** (#8968) A `break` in `node` leaves the switch around it. One with a label leaves a statement that is no tail switch. */
function breaksOut(node: ts.Node): boolean {
  if (ts.isBreakStatement(node)) return node.label === undefined;
  if (ts.isSwitchStatement(node) || ts.isIterationStatement(node, false)) return false;
  return !ts.isFunctionLike(node) && !ts.isClassLike(node) && ts.forEachChild(node, breaksOut) === true;
}

/**
 * (#2857 static-method slice) True if a `super` keyword appears anywhere in the
 * subtree. A whole-subtree scan is deliberately conservative: a `super`
 * reference inside a nested function still binds to the enclosing method's home
 * object, so descending into nested boundaries never misses one. Used to keep a
 * `super`-using static method on the legacy path (its inheritance substrate is
 * the Phase E slice's job), while a plain static method is claimable even under
 * `extends`.
 */
export function referencesSuper(node: ts.Node): boolean {
  let found = false;
  const visit = (n: ts.Node): void => {
    if (found) return;
    if (n.kind === ts.SyntaxKind.SuperKeyword) {
      found = true;
      return;
    }
    ts.forEachChild(n, visit);
  };
  visit(node);
  return found;
}
