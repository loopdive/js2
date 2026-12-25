// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) In what order code runs, and where it leaves that order. */
import { ts } from "../../../ts-api.js";
import { leavesEarly } from "../../control-flow/jumps.js";

export const conditionOf = (loop: ts.IterationStatement): ts.Expression | undefined =>
  ts.isForStatement(loop)
    ? loop.condition
    : ts.isWhileStatement(loop) || ts.isDoStatement(loop)
      ? loop.expression
      : undefined;

/** What a loop evaluates between two runs of its body. */
export function headOf(loop: ts.IterationStatement): readonly ts.Node[] {
  if (isLoopOverValues(loop)) return [loop.initializer];
  return [conditionOf(loop), ts.isForStatement(loop) ? loop.incrementor : undefined].filter(
    (part) => part !== undefined,
  );
}

/** The loop stores a new value into its head in each iteration, and the expression behind it runs once. */
export const isLoopOverValues = (loop: ts.Node): loop is ts.ForInOrOfStatement =>
  ts.isForInStatement(loop) || ts.isForOfStatement(loop);

/** One arm of the `if` does not go on behind it, so what its condition says holds there. */
export const leavesInArm = ({ thenStatement, elseStatement }: ts.IfStatement): boolean =>
  leavesEarly(thenStatement) || leavesEarly(elseStatement);

/** `part` is the first thing `node`, which may not evaluate all of its parts, evaluates. */
export function startsWith(node: ts.Node, part: ts.Node): boolean {
  if (ts.isIfStatement(node) || ts.isSwitchStatement(node)) return part === node.expression;
  if (ts.isConditionalExpression(node)) return part === node.condition;
  if (ts.isBinaryExpression(node)) return part === node.left && !isAssignmentToPattern(node);
  if (ts.isTryStatement(node)) return part === node.tryBlock;
  return ts.isCatchClause(node) || ts.isLabeledStatement(node);
}

const STATEMENTS_IN_ORDER: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.ExpressionStatement,
  ts.SyntaxKind.VariableStatement,
  ts.SyntaxKind.VariableDeclarationList,
  ts.SyntaxKind.VariableDeclaration,
  ts.SyntaxKind.ReturnStatement,
  ts.SyntaxKind.ThrowStatement,
]);
const CHOOSES_OPERAND: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);

/** `node` evaluates all of its parts, in the order they are written in. */
export function runsInOrder(node: ts.Node): boolean {
  if (ts.isBinaryExpression(node)) return !CHOOSES_OPERAND.has(node.operatorToken.kind) && !isAssignmentToPattern(node);
  if (ts.isOptionalChain(node) || ts.isConditionalExpression(node)) return false;
  if (ts.isFunctionLike(node) || ts.isClassLike(node)) return false;
  return ts.isExpression(node) || STATEMENTS_IN_ORDER.has(node.kind);
}

/** The value is evaluated first, and the defaults in the pattern after it. */
const isAssignmentToPattern = ({ left, operatorToken }: ts.BinaryExpression): boolean =>
  operatorToken.kind === ts.SyntaxKind.EqualsToken &&
  (ts.isArrayLiteralExpression(left) || ts.isObjectLiteralExpression(left));
