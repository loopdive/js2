// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";

/** CaseBlockEvaluation starts with undefined. Empty statements, blocks and
 * unlabeled breaks preserve the preceding value. A single-pass do loop also
 * consumes an unlabeled continue without replacing that value. */
export function statementCompletion(statements: readonly ts.Statement[]): ReadonlySet<ts.Statement> | undefined {
  const tail = statements.at(-1);
  if (!tail || !statements.slice(0, -1).every((s) => ts.isExpressionStatement(s) || ts.isEmptyStatement(s))) return;
  const loop = ts.isDoStatement(tail) && tail.expression.kind === ts.SyntaxKind.FalseKeyword;
  let body: ts.Statement = loop ? tail.statement : tail;
  while (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0]!;
  if (!ts.isSwitchStatement(body)) return branchCompletion(tail);
  const values = new Set<ts.ExpressionStatement>();
  function visit(s: ts.Statement): boolean {
    if (ts.isExpressionStatement(s)) {
      values.add(s);
      return true;
    }
    if (ts.isBlock(s)) return s.statements.every(visit);
    return ts.isEmptyStatement(s) || ((ts.isBreakStatement(s) || (loop && ts.isContinueStatement(s))) && !s.label);
  }
  return body.caseBlock.clauses.every((c) => c.statements.every(visit)) ? values : undefined;
}

/** If replaces an empty result with undefined. Iteration retains the last
 * nonempty result across iterations. A nested loop or switch would require
 * a separate accumulator, so decline those before claiming the source. */
function branchCompletion(tail: ts.Statement): ReadonlySet<ts.Statement> | undefined {
  const values = new Set<ts.Statement>();
  const iteration = ts.isWhileStatement(tail) || ts.isDoStatement(tail) || ts.isForStatement(tail);
  function visit(s: ts.Statement): boolean {
    if (ts.isBlock(s)) return s.statements.every(visit);
    if (ts.isIfStatement(s)) {
      values.add(s);
      return visit(s.thenStatement) && (!s.elseStatement || visit(s.elseStatement));
    }
    if (ts.isExpressionStatement(s)) {
      values.add(s);
      return true;
    }
    return ts.isEmptyStatement(s) || (iteration && (ts.isBreakStatement(s) || ts.isContinueStatement(s)) && !s.label);
  }
  if (iteration) return visit(tail.statement) ? values : undefined;
  return ts.isIfStatement(tail) && visit(tail) ? values : undefined;
}
