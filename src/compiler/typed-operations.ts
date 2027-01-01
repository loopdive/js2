// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
//
// (#9513) The operations of a source file that need to know a type: what a share of proven types is a share of. Each
// counts once, whatever it becomes. Not among them are those that work alike for every value (`a = b`, an object
// literal) and those by which the program itself asks for a type (`typeof a`, `a == null`, `a ?? b`).

import { operationKey } from "../ir/text/type-proofs.js";
import {
  isAssignmentOperator,
  isDeleteOperand,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
  storesRightOperand,
} from "../shared/binding-writes.js";
import { ts } from "../ts-api.js";

export interface TypedOperation {
  readonly node: ts.Node;
  /**
   * What the operation asks for the type of. Of a target that it reads and writes, that is the value, beside the object
   * that holds it; a target that it only writes is not among them.
   */
  readonly operands: readonly ts.Expression[];
}

const { SyntaxKind } = ts;
export const EQUALITIES = new Set([
  SyntaxKind.EqualsEqualsToken,
  SyntaxKind.EqualsEqualsEqualsToken,
  SyntaxKind.ExclamationEqualsToken,
  SyntaxKind.ExclamationEqualsEqualsToken,
]);

export const LOGICAL = new Set([SyntaxKind.AmpersandAmpersandToken, SyntaxKind.BarBarToken]);
const isLogical = (node: ts.Node): node is ts.BinaryExpression =>
  ts.isBinaryExpression(node) && LOGICAL.has(node.operatorToken.kind);

/** What is iterated or copied: the literal or call around a spread does the work. */
const spreadsOf = (parts: Iterable<ts.Node> = []): ts.Expression[] =>
  [...parts].flatMap((part) => (ts.isSpreadElement(part) || ts.isSpreadAssignment(part) ? [part.expression] : []));

const orNone = (operands: ts.Expression[]): ts.Expression[] | undefined => (operands.length > 0 ? operands : undefined);

const isMember = (node: ts.Node): node is ts.PropertyAccessExpression | ts.ElementAccessExpression =>
  ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node);

const membersOf = (node: ts.PropertyAccessExpression | ts.ElementAccessExpression): ts.Expression[] =>
  ts.isElementAccessExpression(node) ? [node.expression, node.argumentExpression] : [node.expression];

/** `typeof a`, `null` and `undefined`: what a program compares a value with to learn its type. */
function isTypeQuestion(node: ts.Expression): boolean {
  const inner = skipOuterExpressions(node);
  return (
    ts.isTypeOfExpression(inner) ||
    ts.isVoidExpression(inner) ||
    inner.kind === SyntaxKind.NullKeyword ||
    (ts.isIdentifier(inner) && inner.text === "undefined")
  );
}

function binaryOperands(node: ts.BinaryExpression): ts.Expression[] | undefined {
  const { right } = node;
  const { kind } = node.operatorToken;
  const left = skipOuterExpressions(node.left);
  if (isAssignmentOperator(kind)) {
    const members = isMember(left) ? membersOf(left) : [];
    if (!storesRightOperand(kind)) return [...members, left, right];
    return orNone(members);
  }
  const isTypeless =
    kind === SyntaxKind.CommaToken ||
    kind === SyntaxKind.QuestionQuestionToken ||
    (EQUALITIES.has(kind) && (isTypeQuestion(left) || isTypeQuestion(right)));
  return isTypeless ? undefined : [left, right];
}

/** `a && b` asks for `a`, and for `b` where a condition is what it is for. */
function logicalOperands(node: ts.BinaryExpression): ts.Expression[] | undefined {
  const asked = [...(condition(node.left) ?? []), ...((isTested(node) && condition(node.right)) || [])];
  return orNone(asked);
}

/** The expression, or one that it is part of, is only asked for whether it is true. */
export function isTested(node: ts.Expression): boolean {
  const { parent } = node;
  if (ts.isParenthesizedExpression(parent)) return isTested(parent);
  if (isLogical(parent)) return parent.left === node || isTested(parent);
  if (ts.isPrefixUnaryExpression(parent)) return parent.operator === SyntaxKind.ExclamationToken;
  if (ts.isForStatement(parent) || ts.isConditionalExpression(parent)) return parent.condition === node;
  return (
    (ts.isIfStatement(parent) || ts.isWhileStatement(parent) || ts.isDoStatement(parent)) && parent.expression === node
  );
}

/** Undefined where the tested expression answers `true` or `false`: then its own operation has the question. */
function condition(tested: ts.Expression | undefined): ts.Expression[] | undefined {
  if (!tested) return undefined;
  const inner = skipOuterExpressions(tested);
  const isAnswer =
    inner.kind === SyntaxKind.TrueKeyword ||
    inner.kind === SyntaxKind.FalseKeyword ||
    ts.isDeleteExpression(inner) ||
    (ts.isPrefixUnaryExpression(inner) && inner.operator === SyntaxKind.ExclamationToken) ||
    (ts.isBinaryExpression(inner) && (LOGICAL.has(inner.operatorToken.kind) || isComparison(inner.operatorToken.kind)));
  return isAnswer ? undefined : [tested];
}

const isComparison = (kind: ts.SyntaxKind): boolean =>
  EQUALITIES.has(kind) ||
  (kind >= SyntaxKind.LessThanToken && kind <= SyntaxKind.GreaterThanEqualsToken) ||
  kind === SyntaxKind.InstanceOfKeyword ||
  kind === SyntaxKind.InKeyword;

/** Undefined for a node that is no such operation. */
function operandsOf(node: ts.Node): readonly ts.Expression[] | undefined {
  if (isLogical(node)) return logicalOperands(node);
  if (ts.isBinaryExpression(node)) return binaryOperands(node);
  if (isMember(node)) return isPartOfOther(node) ? undefined : membersOf(node);
  if (ts.isCallExpression(node)) {
    const callee = skipOuterExpressions(node.expression);
    if (callee.kind === SyntaxKind.SuperKeyword || callee.kind === SyntaxKind.ImportKeyword) return undefined;
    return [...(isMember(callee) ? membersOf(callee) : [callee]), ...spreadsOf(node.arguments)];
  }
  if (ts.isNewExpression(node)) return [node.expression, ...spreadsOf(node.arguments)];
  if (ts.isArrayLiteralExpression(node)) return orNone(spreadsOf(node.elements));
  if (ts.isObjectLiteralExpression(node)) return orNone(spreadsOf(node.properties));
  if (ts.isPrefixUnaryExpression(node) && node.operator === SyntaxKind.ExclamationToken) return condition(node.operand);
  if (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) return unaryOperands(node);
  if (ts.isTemplateExpression(node)) return node.templateSpans.map(({ expression }) => expression);
  if (ts.isForOfStatement(node) || ts.isForInStatement(node) || ts.isSwitchStatement(node)) return [node.expression];
  if (ts.isIfStatement(node) || ts.isWhileStatement(node) || ts.isDoStatement(node)) return condition(node.expression);
  if (ts.isForStatement(node) || ts.isConditionalExpression(node)) return condition(node.condition);
  if (ts.isVariableDeclarationList(node)) return destructured(node);
  if (ts.isDeleteExpression(node)) return isMember(node.expression) ? membersOf(node.expression) : undefined;
  return undefined;
}

function destructured({ declarations }: ts.VariableDeclarationList): ts.Expression[] | undefined {
  return orNone(
    declarations.flatMap(({ name, initializer }) => (initializer && !ts.isIdentifier(name) ? [initializer] : [])),
  );
}

/** `-1` is a constant. */
function unaryOperands(node: ts.PrefixUnaryExpression | ts.PostfixUnaryExpression): ts.Expression[] | undefined {
  const operand = skipOuterExpressions(node.operand);
  if (ts.isNumericLiteral(operand)) return undefined;
  return isMember(operand) && isStoreTarget(operand) ? [...membersOf(operand), operand] : [operand];
}

/** A member that is called, written or deleted belongs to the operation that does so. */
export function isPartOfOther(node: ts.Expression): boolean {
  const whole = outermostParenthesized(node);
  const isCallee = ts.isCallExpression(whole.parent) && whole.parent.expression === whole;
  return isCallee || isStoreTarget(node) || isDeleteOperand(node);
}

export function typedOperations(source: ts.SourceFile): TypedOperation[] {
  const found: TypedOperation[] = [];
  const visit = (node: ts.Node): void => {
    const operands = operandsOf(node);
    if (operands) found.push({ node, operands });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** An operation of a file as the trace of the lowering names its place. */
export function keyOfOperation(source: ts.SourceFile, node: ts.Node): string {
  const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
  return operationKey({ line: line + 1, column: character, end: node.end });
}

/** All of them. */
export function operationKeys(source: ts.SourceFile): ReadonlySet<string> {
  return new Set(typedOperations(source).map(({ node }) => keyOfOperation(source, node)));
}
