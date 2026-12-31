// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import type { PageNames } from "./page-library.js";

const literal = (value: ts.Expression): boolean =>
  ts.isStringLiteralLike(value) ||
  ts.isNumericLiteral(value) ||
  value.kind === ts.SyntaxKind.TrueKeyword ||
  value.kind === ts.SyntaxKind.FalseKeyword ||
  value.kind === ts.SyntaxKind.NullKeyword;

/**
 * Prove every outgoing value is primitive from the whole script. A page object
 * can be a receiver, never an argument. Promises can pass callbacks implicitly,
 * so any optional library feature keeps the full protocol.
 */
export function sendsOnlyLiterals(source: ts.SourceFile, page: PageNames): boolean {
  if (
    page.globals.size !== 1 ||
    !page.globals.has("document") ||
    page.parts.size ||
    page.mirrored.size ||
    page.replaced.size ||
    ts.isExternalModule(source)
  )
    return false;

  function access(node: ts.Expression): boolean {
    if (ts.isIdentifier(node)) return node.text === "document";
    if (ts.isOptionalChain(node)) return false;
    const call = ts.isCallExpression(node);
    const member = call ? node.expression : node;
    return (
      ts.isPropertyAccessExpression(member) &&
      page.members.get(member.name.text) === (call ? "method" : "property") &&
      (!call || node.arguments.every(literal)) &&
      access(member.expression)
    );
  }

  return source.statements.every((statement) => {
    if (!ts.isExpressionStatement(statement)) return false;
    const expr = statement.expression;
    if (!ts.isBinaryExpression(expr)) return access(expr);
    return (
      expr.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(expr.left) &&
      literal(expr.right) &&
      access(expr.left)
    );
  });
}
