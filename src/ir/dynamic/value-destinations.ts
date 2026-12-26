// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** Where the syntax takes the value of an expression, for `source-dynamic-contracts.ts`. */
import { ts } from "../../ts-api.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";

/**
 * `node`'s value is its parent's (a parenthesis, a conditional's branch, a comma's result, since #7354 T an
 * operand of `||`/`&&`/`??`, which yields one of its operands): the parent's flow counts. A conditional's test has no
 * contextual type, so skipping it too loses no check. (#8622) An element or a property of a literal is held by the
 * realm's array or object as the carrier: only the place the literal itself flows into can type it. (#8978) An `await`
 * yields its operand's settled value as the carrier, so the place that takes the result counts.
 */
export function passedOn(node: ts.Expression): boolean {
  const { parent } = node;
  if (
    ts.isParenthesizedExpression(parent) ||
    ts.isAwaitExpression(parent) ||
    ts.isConditionalExpression(parent) ||
    ts.isArrayLiteralExpression(parent) ||
    ts.isPropertyAssignment(parent)
  )
    return true;
  if (ts.isShorthandPropertyAssignment(parent)) return parent.name === node;
  if (!ts.isBinaryExpression(parent)) return false;
  const operator = parent.operatorToken.kind;
  return (
    (operator === ts.SyntaxKind.CommaToken && parent.right === node) ||
    operator === ts.SyntaxKind.BarBarToken ||
    operator === ts.SyntaxKind.AmpersandAmpersandToken ||
    operator === ts.SyntaxKind.QuestionQuestionToken
  );
}

/**
 * (#7928) A value a binding pattern reads by [[Get]]s (`lowerDynamicBindingPattern`) as a dynamic value: a pattern's
 * initializer or a pattern element's default, whose contextual type is the pattern's implied type. (#8401) The operand
 * of an `await` there takes that type through it.
 */
export function destructuredValue(value: ts.Expression): boolean {
  let node: ts.Node = value;
  while (ts.isAwaitExpression(node.parent)) node = node.parent;
  const { parent } = node;
  if (ts.isBindingElement(parent)) return parent.initializer === node;
  return (
    (ts.isVariableDeclaration(parent) || ts.isParameter(parent)) &&
    parent.initializer === node &&
    !ts.isIdentifier(parent.name)
  );
}

/**
 * (#9161) `fn` is an unannotated decorator, or a function one answers: it is called on carriers and answers one, though
 * the checker gives both the contract of the decorated element.
 */
export function isDecoratorCode(fn: ts.Node): boolean {
  if (!(ts.isArrowFunction(fn) || ts.isFunctionExpression(fn)) || syntacticAnnotation(fn)) return false;
  let value: ts.Expression = fn;
  while (passedOn(value)) value = value.parent as ts.Expression;
  const { parent } = value;
  if (ts.isArrowFunction(parent)) return isDecoratorCode(parent);
  if (ts.isReturnStatement(parent)) return isDecoratorCode(ts.findAncestor(parent, ts.isFunctionLike)!);
  return ts.isDecorator(parent);
}
