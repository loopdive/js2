// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";

/** A switch or iteration starts with undefined. Empty statements, blocks and
 * unlabeled breaks preserve the preceding value. Loop headers and prefix statements never
 * contribute values. Only a single-pass do loop can wrap a switch here. */
export function controlFlowCompletion(
  statements: readonly ts.Statement[],
): ReadonlySet<ts.ExpressionStatement> | undefined {
  const tail = statements.at(-1);
  if (!tail || !statements.slice(0, -1).every((s) => ts.isExpressionStatement(s) || ts.isEmptyStatement(s))) return;
  const loop = ts.isDoStatement(tail) && tail.expression.kind === ts.SyntaxKind.FalseKeyword;
  let body: ts.Statement = loop ? tail.statement : tail;
  while (ts.isBlock(body) && body.statements.length === 1) body = body.statements[0]!;
  const iteration = ts.isIterationStatement(tail, false);
  if (!iteration && !ts.isSwitchStatement(body)) return;
  const values = new Set<ts.ExpressionStatement>();
  function visit(s: ts.Statement): boolean {
    if (ts.isExpressionStatement(s)) {
      values.add(s);
      return true;
    }
    if (ts.isBlock(s)) return s.statements.every(visit);
    return ts.isEmptyStatement(s) || ((ts.isBreakStatement(s) || (iteration && ts.isContinueStatement(s))) && !s.label);
  }
  if (!ts.isSwitchStatement(body)) return iteration && visit(tail.statement) ? values : undefined;
  return body.caseBlock.clauses.every((c) => c.statements.every(visit)) ? values : undefined;
}

/** Only assignment statements that participate in the loop's completion
 * may write through to an outer Script var. Resolve each target again on
 * the bound tree before admitting the program. */
export function loopStoreTargets(script: ts.SourceFile): Set<ts.Identifier> {
  const targets = new Set<ts.Identifier>();
  const tail = script.statements.at(-1);
  if (!tail || !ts.isIterationStatement(tail, false)) return targets;
  for (const { expression } of controlFlowCompletion(script.statements) ?? []) {
    if (
      ts.isBinaryExpression(expression) &&
      expression.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(expression.left)
    )
      targets.add(expression.left);
  }
  return targets;
}
