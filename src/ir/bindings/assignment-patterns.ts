// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#8113) Which array and object literals are assignment patterns (§13.15.5), by their position alone.
import { ts } from "../../ts-api.js";

/** An array or object literal read as an AssignmentPattern. */
export type AssignmentPattern = ts.ArrayLiteralExpression | ts.ObjectLiteralExpression;

export function isAssignmentPattern(node: ts.Node): node is AssignmentPattern {
  return ts.isArrayLiteralExpression(node) || ts.isObjectLiteralExpression(node);
}

/**
 * Whether `node` is an assignment pattern, a pattern nested in one or a target of one: written, never read, so
 * TypeScript types it by the pattern. Each target's store checks the value it gets.
 */
export function isAssignmentPatternPart(node: ts.Node): boolean {
  const parent = node.parent;
  if (isAssignmentPattern(node) && isPatternRootPosition(node, parent)) return true;
  if (ts.isArrayLiteralExpression(parent) || ts.isSpreadElement(parent) || ts.isParenthesizedExpression(parent))
    return isAssignmentPatternPart(parent);
  if (isPlainAssignment(parent) && parent.left === node) return isAssignmentPatternPart(parent);
  if (
    (ts.isPropertyAssignment(parent) && parent.initializer === node) ||
    (ts.isShorthandPropertyAssignment(parent) && parent.name === node) ||
    ts.isSpreadAssignment(parent)
  )
    return isAssignmentPatternPart(parent.parent);
  return false;
}

function isPatternRootPosition(pattern: AssignmentPattern, parent: ts.Node): boolean {
  return (
    (isPlainAssignment(parent) && parent.left === pattern) ||
    ((ts.isForOfStatement(parent) || ts.isForInStatement(parent)) && parent.initializer === pattern)
  );
}

export function isPlainAssignment(node: ts.Node): node is ts.BinaryExpression {
  return ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken;
}
