// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";
import { stripParens } from "../../shared/binding-writes.js";

/**
 * (#5163 S3) Peel a chained assignment `a = b = c = e` into its targets
 * (OUTERMOST first: `[a, b, c]`) and the single innermost RHS `e`.
 *
 * Returns `null` when `expr` is not a chain — i.e. its RHS is not itself a
 * plain `=` assignment — so a caller can fall through to the ordinary
 * single-target arms. Exported because the selector and the builder must agree
 * on the peel EXACTLY: a chain admitted with one target list and lowered with
 * another is a selector⇄builder divergence.
 */
export function peelAssignmentChain(
  expr: ts.BinaryExpression,
): { readonly targets: readonly ts.Expression[]; readonly rhs: ts.Expression } | null {
  const targets: ts.Expression[] = [];
  let current = expr;
  for (;;) {
    targets.push(stripParens(current.left));
    const right = stripParens(current.right);
    if (ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      current = right;
      continue;
    }
    return targets.length > 1 ? { targets, rhs: current.right } : null;
  }
}

/**
 * (#4459) Does this ExpressionStatement's expression MUTATE a binding the
 * dedicated statement arms own?
 *
 * The value-discard arm is deliberately additive: it must never swallow a
 * shape that already has a purpose-built arm (identifier / property /
 * element assignment, compound assignment, `++`/`--`), because those arms
 * carry binding bookkeeping the generic expression walker does not do —
 * `clearProjectionBinding`, class-binding propagation, module-slot writes.
 * A statement whose TOP-LEVEL operator is an assignment or update therefore
 * keeps its existing arm and its existing rejection label; the discard arm
 * only ever sees value-producing expressions.
 */
export function expressionStatementMutatesAtTopLevel(expr: ts.Expression): boolean {
  let candidate = expr;
  while (ts.isParenthesizedExpression(candidate)) candidate = candidate.expression;
  if (ts.isBinaryExpression(candidate)) {
    // `=` plus every compound form (`+=`, `**=`, `>>>=`, `&&=`, `??=`, …).
    // The contiguous `FirstAssignment..LastAssignment` SyntaxKind range is
    // the enum's own definition of that set — `ts.isAssignmentOperator` is
    // TypeScript-internal and not on the public `typescript.d.ts` surface.
    const kind = candidate.operatorToken.kind;
    return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
  }
  if (ts.isPrefixUnaryExpression(candidate) || ts.isPostfixUnaryExpression(candidate)) {
    return candidate.operator === ts.SyntaxKind.PlusPlusToken || candidate.operator === ts.SyntaxKind.MinusMinusToken;
  }
  if (ts.isDeleteExpression(candidate)) return true;
  return false;
}

export function isAssignmentOperatorKind(kind: ts.SyntaxKind): boolean {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;
}
