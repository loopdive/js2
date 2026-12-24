// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";

/** CaseBlockEvaluation starts with undefined. Empty statements, blocks and
 * unlabeled breaks preserve the preceding value. A single-pass do loop also
 * consumes an unlabeled continue without replacing that value. */
export function switchCompletion(statements: readonly ts.Statement[]): ReadonlySet<ts.ExpressionStatement> | undefined {
  const tail = statements.at(-1);
  if (!tail || !statements.slice(0, -1).every((s) => ts.isExpressionStatement(s) || ts.isEmptyStatement(s))) return;
  const loop = ts.isDoStatement(tail) && tail.expression.kind === ts.SyntaxKind.FalseKeyword;
  let body: ts.Statement = loop ? tail.statement : tail;
  while (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0]!;
  if (!ts.isSwitchStatement(body)) return;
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
