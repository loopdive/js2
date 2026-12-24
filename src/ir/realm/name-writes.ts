// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * The names a node writes, the value each write stores, and whether it can reach the global binding: the questions
 * `builtin-global-binding.ts`'s walk over the sources asks of a write (`declared-name-binding.ts` has those of a
 * declaration, `realm-member-writes.ts` those of a member). Syntax only; no checker.
 */
import { isNonReferenceName, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { resolvesBelowGlobal } from "../analysis/ast-scope.js";
import { ANY } from "./declared-name-binding.js";
import type { NameBinding } from "./realm-member-writes.js";

/** The names a global-object alias reaches the global bindings through. */
export const GLOBAL_ALIASES: ReadonlySet<string> = new Set(["globalThis", "global", "window", "self"]);

const isAssignment = (kind: ts.SyntaxKind): boolean =>
  kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment;

/** The names an assignment target writes: identifiers of a destructuring pattern, a global alias's member. */
function targetNames(written: ts.Expression, into: Set<ts.MemberName>): void {
  // (#7350 B3a) A type assertion (`(String as any) = …`) writes what it asserts, like a parenthesis.
  const target = skipOuterExpressions(written);
  if (ts.isIdentifier(target)) into.add(target);
  else if (ts.isPropertyAccessExpression(target)) {
    const object = skipOuterExpressions(target.expression);
    if (object.kind === ts.SyntaxKind.ThisKeyword || (ts.isIdentifier(object) && GLOBAL_ALIASES.has(object.text)))
      into.add(target.name);
  } else if (ts.isArrayLiteralExpression(target))
    target.elements.forEach((element) => targetNames(ts.isSpreadElement(element) ? element.expression : element, into));
  else if (ts.isObjectLiteralExpression(target))
    for (const property of target.properties) {
      if (ts.isShorthandPropertyAssignment(property)) into.add(property.name);
      else if (ts.isPropertyAssignment(property)) targetNames(property.initializer, into);
      else if (ts.isSpreadAssignment(property)) targetNames(property.expression, into);
    }
  else if (ts.isBinaryExpression(target) && target.operatorToken.kind === ts.SyntaxKind.EqualsToken)
    targetNames(target.left, into);
}

/** The value an assignment `x op= e` stores in `x`: `e` through a chain of `=`, `e` for a logical assignment. */
function assignedValue(assignment: ts.BinaryExpression): ts.Expression {
  switch (assignment.operatorToken.kind) {
    case ts.SyntaxKind.EqualsToken: {
      const right = skipOuterExpressions(assignment.right);
      return ts.isBinaryExpression(right) && right.operatorToken.kind === ts.SyntaxKind.EqualsToken
        ? assignedValue(right)
        : assignment.right;
    }
    case ts.SyntaxKind.BarBarEqualsToken:
    case ts.SyntaxKind.AmpersandAmpersandEqualsToken:
    case ts.SyntaxKind.QuestionQuestionEqualsToken:
      return assignment.right;
    default:
      return assignment;
  }
}

/** Reading the same bare binding before PutValue cannot create it if it was absent. */
function isSelfAssignment(assignment: ts.BinaryExpression): boolean {
  const target = skipOuterExpressions(assignment.left);
  const value = skipOuterExpressions(assignment.right);
  return ts.isIdentifier(target) && ts.isIdentifier(value) && target.text === value.text;
}

/** A write of a name. `creates`: it can add the global binding of a name that has none, not only change it. */
export interface NameWrite {
  readonly name: ts.MemberName;
  readonly binding: NameBinding;
  readonly creates: boolean;
}

/** The writes `node` itself makes, not its children: an assignment, `++` / `--`, `delete`, a for-in / for-of target. */
export function nameWrites(node: ts.Node): readonly NameWrite[] {
  if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
    const creates = node.operatorToken.kind === ts.SyntaxKind.EqualsToken && !isSelfAssignment(node);
    return valueWrites(node.left, assignedValue(node), creates);
  }
  if (
    (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
    (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken)
  )
    return valueWrites(node.operand, node, false);
  if (ts.isDeleteExpression(node)) return targetWrites(node.expression, false);
  if ((ts.isForInStatement(node) || ts.isForOfStatement(node)) && !ts.isVariableDeclarationList(node.initializer))
    return targetWrites(node.initializer, true);
  return [];
}

function valueWrites(target: ts.Expression, value: ts.Expression, creates: boolean): readonly NameWrite[] {
  const name = skipOuterExpressions(target);
  return ts.isIdentifier(name)
    ? [{ name, binding: { kind: "assigned", value }, creates }]
    : targetWrites(name, creates);
}

function targetWrites(target: ts.Expression, creates: boolean): readonly NameWrite[] {
  const names = new Set<ts.MemberName>();
  targetNames(target, names);
  return [...names].map((name) => ({ name, binding: ANY, creates }));
}

/**
 * (#8806) Whether a write of `name` may store into the global of that name: a bare name no scope below the global one
 * binds, or a member name (`globalThis.X = …`), which is the global object's whatever the scopes around it bind.
 */
export const mayWriteGlobal = (name: ts.MemberName): boolean =>
  !ts.isIdentifier(name) || isNonReferenceName(name) || !resolvesBelowGlobal(name);
