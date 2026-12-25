// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../ts-api.js";
import { isUnshadowedGlobalConstant } from "./ambient-intrinsics.js";

/**
 * Fold only string literals, parentheses, and string-only additions. None evaluate user code. `named` answers the
 * string an identifier holds, where the caller knows one.
 */
export function constantStringValue(
  expr: ts.Expression,
  named?: (name: ts.Identifier) => string | undefined,
): string | undefined {
  let node = expr;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (named && ts.isIdentifier(node)) return named(node);
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = constantStringValue(node.left, named);
    const right = constantStringValue(node.right, named);
    if (left !== undefined && right !== undefined) return left + right;
  }
  return undefined;
}

/**
 * The ToString (§7.1.17) of an expression whose value is a primitive the source spells, which evaluates no user code:
 * a {@link constantStringValue}, `null`, `true`, `false`, a numeric literal other than a legacy octal one, `void` of a
 * literal, or an unshadowed `undefined`, `NaN` or `Infinity`. CreateDynamicFunction applies it to each argument.
 */
export function primitiveToStringValue(expr: ts.Expression): string | undefined {
  let node = expr;
  while (ts.isParenthesizedExpression(node)) node = node.expression;
  if (node.kind === ts.SyntaxKind.NullKeyword) return "null";
  if (node.kind === ts.SyntaxKind.TrueKeyword) return "true";
  if (node.kind === ts.SyntaxKind.FalseKeyword) return "false";
  if (ts.isNumericLiteral(node)) return /^0\d/.test(node.getText()) ? undefined : String(Number(node.text));
  if (ts.isVoidExpression(node) && ts.isLiteralExpression(node.expression)) return "undefined";
  if (isUnshadowedGlobalConstant(node)) return (node as ts.Identifier).text;
  return constantStringValue(node);
}

/** The {@link primitiveToStringValue} of each expression, where every one has it. */
export function constantTexts(expressions: readonly ts.Expression[]): readonly string[] | undefined {
  const texts = expressions.map(primitiveToStringValue);
  return texts.every((text) => text !== undefined) ? texts : undefined;
}
