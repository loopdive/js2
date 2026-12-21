// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.

import { ts } from "../../ts-api.js";

function ownRead(expr: ts.Expression) {
  return ts.isPropertyAccessExpression(expr) &&
    !expr.questionDotToken &&
    ts.isIdentifier(expr.name) &&
    expr.expression.kind === ts.SyntaxKind.ThisKeyword
    ? expr.name.text
    : undefined;
}

function read(stmt: ts.Statement | undefined) {
  if (
    !stmt ||
    !ts.isVariableStatement(stmt) ||
    (stmt.declarationList.flags & ts.NodeFlags.BlockScoped) !== 0 ||
    stmt.declarationList.declarations.length !== 1
  )
    return;
  const declaration = stmt.declarationList.declarations[0]!;
  const { name, initializer } = declaration;
  if (
    !ts.isIdentifier(name) ||
    declaration.type !== undefined ||
    !initializer ||
    !ts.isCallExpression(initializer) ||
    initializer.questionDotToken ||
    initializer.arguments.length !== 1 ||
    !ts.isPropertyAccessExpression(initializer.expression) ||
    initializer.expression.questionDotToken ||
    !ts.isIdentifier(initializer.expression.name) ||
    initializer.expression.name.text !== "charCodeAt"
  )
    return;
  const input = ownRead(initializer.expression.expression);
  const index = initializer.arguments[0]!;
  if (
    !input ||
    !ts.isBinaryExpression(index) ||
    index.operatorToken.kind !== ts.SyntaxKind.PlusToken ||
    !ts.isNumericLiteral(index.right)
  )
    return;
  const position = ownRead(index.left);
  const offset = Number(index.right.text);
  if (!position || position === input || !Number.isInteger(offset) || offset < 0 || offset > 8) return;
  return { name: name.text, initializer, input, position, offset };
}

const comparisons = new Set([
  ts.SyntaxKind.LessThanToken,
  ts.SyntaxKind.LessThanEqualsToken,
  ts.SyntaxKind.GreaterThanToken,
  ts.SyntaxKind.GreaterThanEqualsToken,
  ts.SyntaxKind.EqualsEqualsEqualsToken,
  ts.SyntaxKind.ExclamationEqualsEqualsToken,
]);

// On a probe hit the earlier value is a primitive Number. Only comparisons
// of that Number with literals, or their Boolean combinations, can lead to
// the second declaration. The early-return path never evaluates it in JS.
function pureComparison(expr: ts.Expression, name: string, depth = 0): boolean {
  if (depth > 8) return false;
  if (ts.isParenthesizedExpression(expr)) return pureComparison(expr.expression, name, depth + 1);
  if (!ts.isBinaryExpression(expr)) return false;
  const { left, right, operatorToken } = expr;
  if (operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || operatorToken.kind === ts.SyntaxKind.BarBarToken)
    return pureComparison(left, name, depth + 1) && pureComparison(right, name, depth + 1);
  const named = (part: ts.Expression) => ts.isIdentifier(part) && part.text === name;
  return (
    comparisons.has(operatorToken.kind) &&
    ((named(left) && ts.isNumericLiteral(right)) || (named(right) && ts.isNumericLiteral(left)))
  );
}

export function planScannerLookahead(stmts: readonly ts.Statement[]) {
  const first = read(stmts[0]);
  if (!first) return;
  const owner = stmts[0]!.parent;
  if (!owner || !ts.isBlock(owner) || owner.statements[0] !== stmts[0] || !ts.isFunctionLike(owner.parent)) return;
  let second = read(stmts[1]);
  const condition = stmts[1];
  if (!second && condition && ts.isIfStatement(condition) && !condition.elseStatement) {
    const arm = condition.thenStatement;
    const exit = ts.isBlock(arm) && arm.statements.length === 1 ? arm.statements[0]! : arm;
    if (ts.isReturnStatement(exit) && pureComparison(condition.expression, first.name)) second = read(stmts[2]);
  }
  if (!second || first.name === second.name || first.input !== second.input || first.position !== second.position)
    return;
  return { first, second };
}
