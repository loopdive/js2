// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9049, #9107) The tests only a number passes: behind `v`, `v < x` and `a && v < x`, `v` is neither `undefined` nor NaN. */
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { isRelationalOperator } from "./operand-admissibility.js";

export interface Test {
  readonly condition: ts.Expression;
  readonly whenTrue: ts.Node;
  readonly whenFalse?: ts.Node;
}

/** The condition `node` tests, and what runs or is evaluated next. */
export function testOf(node: ts.Node): Test | undefined {
  if (ts.isIfStatement(node))
    return { condition: node.expression, whenTrue: node.thenStatement, whenFalse: node.elseStatement };
  if (ts.isConditionalExpression(node)) return node;
  if (ts.isWhileStatement(node)) return { condition: node.expression, whenTrue: node.statement };
  if (ts.isForStatement(node)) return node.condition && { condition: node.condition, whenTrue: node.statement };
  return ts.isBinaryExpression(node) && isConjunction(node)
    ? { condition: node.left, whenTrue: node.right }
    : undefined;
}

const isConjunction = ({ operatorToken }: ts.BinaryExpression): boolean =>
  operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken;

/** Neither `undefined` nor NaN passes the condition for the variable `names` tells: `v`, `v < x`, `x >= v`. */
export function showsNumber(condition: ts.Expression, names: (name: ts.Identifier) => boolean): boolean {
  const test = skipOuterExpressions(condition);
  if (ts.isIdentifier(test)) return names(test);
  if (!ts.isBinaryExpression(test)) return false;
  const operands = [test.left, test.right];
  if (isConjunction(test)) return operands.some((operand) => showsNumber(operand, names));
  if (!isRelationalOperator(test.operatorToken.kind)) return false;
  return operands.map(skipOuterExpressions).some((operand) => ts.isIdentifier(operand) && names(operand));
}

/** `read` runs only if such a test of the variable `names` tells passed before it. */
export function isBehindNumberTest(read: ts.Node, names: (name: ts.Identifier) => boolean): boolean {
  const { parent } = read;
  if (!parent) return false;
  const test = testOf(parent);
  return (test?.whenTrue === read && showsNumber(test.condition, names)) || isBehindNumberTest(parent, names);
}
