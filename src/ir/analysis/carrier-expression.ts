// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#7338) The ONE definition of "this expression lowers to the dynamic
 * carrier", over source shape. from-ast reads it with the bindings it has
 * lowered (`expressionProducesDynamic`); the selector reads it with the
 * carriers the `Object` statics table introduces (`lowersToCarrier`), so the
 * two cannot disagree on how a carrier flows through an expression, only on
 * which leaves are carriers.
 *
 * A carrier flows through parentheses, a member or element read, a method
 * call on it (`recv.m()` answers the carrier), the right side of a comma or
 * an `=` assignment, a conditional whose arms are both carriers, and a `+`
 * with a carrier operand. (#7354 W) `mayYieldCarrier` asks the "may" question
 * over the same walk.
 */

import { ts } from "../../ts-api.js";
import { remembered } from "../dynamic/remembered-answers.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { isCarrierAddition } from "./operand-admissibility.js";

/** What a side knows about the leaves of an expression. */
export interface CarrierLeaves {
  /** An identifier or `this`: its binding holds the carrier. */
  readonly binding: (node: ts.Identifier | ts.ThisExpression) => boolean;
  /**
   * A call's own answer; undefined for a method call whose answer is its
   * receiver's (the carrier's method call answers the carrier).
   */
  readonly call: (call: ts.CallExpression) => boolean | undefined;
  /** A conditional whose arms are not both carriers but that still lowers to one; it asks the arms of these `leaves`. */
  readonly conditional?: (conditional: ts.ConditionalExpression, leaves: CarrierLeaves) => boolean;
  /** A `+` operand that adds as the carrier though it is not one (a fresh wrapper's ToPrimitive). */
  readonly addsAsCarrier?: (operand: ts.Expression) => boolean;
  /** (#8369) A typed value that reaches its user boxed. */
  readonly boxedForItsUser?: (value: ts.Expression) => boolean;
}

/** Every value `expression` can yield is the carrier. */
export function producesCarrier(expression: ts.Expression, leaves: CarrierLeaves): boolean {
  return yieldsCarrier(expression, leaves, "every");
}

/**
 * (#7354 W) Some value `expression` can yield may be the carrier: the "may" dual of {@link producesCarrier}. A proof
 * that an expression has one primitive representation fails when any of its values may be the carrier. Beyond the
 * flows both questions share, this conservative check follows nullish coalescing and type projections.
 */
export function mayYieldCarrier(expression: ts.Expression, leaves: CarrierLeaves): boolean {
  return leaves.boxedForItsUser?.(expression) === true || yieldsCarrier(expression, leaves, "some");
}

/** How the values an expression can yield combine: all of them, or any one. */
type Quantifier = "every" | "some";

function yieldsCarrier(expression: ts.Expression, leaves: CarrierLeaves, quantifier: Quantifier): boolean {
  const carrier = (inner: ts.Expression) => yieldsCarrier(inner, leaves, quantifier);
  const leaf = (e: ts.Expression): boolean => {
    if (ts.isIdentifier(e) || e.kind === ts.SyntaxKind.ThisKeyword) return leaves.binding(e as ts.Identifier);
    if (ts.isPropertyAccessExpression(e) || ts.isElementAccessExpression(e)) return carrier(e.expression);
    if (ts.isCallExpression(e)) {
      const answer = leaves.call(e);
      if (answer !== undefined) return answer;
      return ts.isPropertyAccessExpression(e.expression) && carrier(e.expression.expression);
    }
    if (ts.isBinaryExpression(e) && yieldsOperand(e.operatorToken.kind)) {
      if (quantifier === "some") return carrier(e.left) || carrier(e.right);
      return e.operatorToken.kind !== ts.SyntaxKind.QuestionQuestionToken && carrier(e.left) && carrier(e.right);
    }
    if (quantifier === "some") {
      const projected = skipOuterExpressions(e);
      if (projected !== e) return carrier(projected);
    }
    return isCarrierAddition(e, (operand) => carrier(operand) || leaves.addsAsCarrier?.(operand) === true);
  };
  return yieldedValues(expression, leaf, quantifier, (conditional) => conditionalYieldsCarrier(conditional, leaves));
}

const conditionalAnswers = new WeakMap<CarrierLeaves, (conditional: ts.ConditionalExpression) => boolean>();

/**
 * `leaves.conditional`, asked once per conditional (#9264): it walks the arms again, which would double the work with
 * each nested `a ? b : c ? d : e`.
 */
function conditionalYieldsCarrier(conditional: ts.ConditionalExpression, leaves: CarrierLeaves): boolean {
  const known = conditionalAnswers.get(leaves);
  const answer = known ?? remembered((asked) => leaves.conditional?.(asked, leaves) === true);
  if (!known) conditionalAnswers.set(leaves, answer);
  return answer(conditional);
}

/**
 * Every value `expression` can yield passes `leaf`: a conditional yields either arm (or passes as a
 * whole by `conditional`), a comma or an `=` assignment its right side, anything else itself.
 */
export function everyYieldedValue(
  expression: ts.Expression,
  leaf: (value: ts.Expression) => boolean,
  conditional?: (conditional: ts.ConditionalExpression) => boolean,
): boolean {
  return yieldedValues(expression, leaf, "every", conditional);
}

/** Some value `expression` can yield passes `leaf`. */
export const someYieldedValue = (expression: ts.Expression, leaf: (value: ts.Expression) => boolean): boolean =>
  yieldedValues(expression, leaf, "some");

function yieldedValues(
  expression: ts.Expression,
  leaf: (value: ts.Expression) => boolean,
  quantifier: Quantifier,
  conditional?: (conditional: ts.ConditionalExpression) => boolean,
): boolean {
  let e = expression;
  while (ts.isParenthesizedExpression(e)) e = e.expression;
  const each = (inner: ts.Expression) => yieldedValues(inner, leaf, quantifier, conditional);
  if (ts.isConditionalExpression(e)) {
    const arms = quantifier === "every" ? each(e.whenTrue) && each(e.whenFalse) : each(e.whenTrue) || each(e.whenFalse);
    return arms || conditional?.(e) === true;
  }
  if (yieldsRight(e)) return each(e.right);
  return leaf(e);
}

/** `&&` / `||` / `??`: the value is one of the operands. */
function yieldsOperand(op: ts.SyntaxKind): boolean {
  return (
    op === ts.SyntaxKind.AmpersandAmpersandToken ||
    op === ts.SyntaxKind.BarBarToken ||
    op === ts.SyntaxKind.QuestionQuestionToken
  );
}

/**
 * `&&`, `||`, `??`, `+` and their assignments: the value is an operand, or the sum of both. A dynamic operand makes it
 * dynamic; every other binary operator but a comma and `=` answers a number, a BigInt or a Boolean.
 */
export function yieldsOperandOrSum(e: ts.Expression): e is ts.BinaryExpression {
  return ts.isBinaryExpression(e) && OPERAND_OR_SUM.has(e.operatorToken.kind);
}

/** `&&`, `||`, `??` and their assignments: the value is one of the operands. */
export function yieldsEitherOperand(e: ts.Expression): e is ts.BinaryExpression {
  return ts.isBinaryExpression(e) && EITHER_OPERAND.has(e.operatorToken.kind);
}

/** Of these operators, whether the value is the left operand where that is `undefined`: `||` and `??` yield the right. */
export const yieldsUndefinedLeft = ({ operatorToken: { kind } }: ts.BinaryExpression): boolean =>
  kind === ts.SyntaxKind.AmpersandAmpersandToken || kind === ts.SyntaxKind.AmpersandAmpersandEqualsToken;

const EITHER_OPERAND: ReadonlySet<ts.SyntaxKind> = new Set([
  ts.SyntaxKind.BarBarToken,
  ts.SyntaxKind.AmpersandAmpersandToken,
  ts.SyntaxKind.QuestionQuestionToken,
  ts.SyntaxKind.BarBarEqualsToken,
  ts.SyntaxKind.AmpersandAmpersandEqualsToken,
  ts.SyntaxKind.QuestionQuestionEqualsToken,
]);
const OPERAND_OR_SUM: ReadonlySet<ts.SyntaxKind> = new Set([
  ...EITHER_OPERAND,
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.PlusEqualsToken,
]);

/** A comma or an `=` assignment: its value is its right side's. */
export function yieldsRight(e: ts.Expression): e is ts.BinaryExpression {
  if (!ts.isBinaryExpression(e)) return false;
  const op = e.operatorToken.kind;
  return op === ts.SyntaxKind.CommaToken || op === ts.SyntaxKind.EqualsToken;
}

/** The operands that `node` hands on as its value or chooses between; none for any other expression. */
function chosenOperands(node: ts.Expression): readonly ts.Expression[] {
  if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
  if (yieldsRight(node)) return [node.right];
  return yieldsEitherOperand(node) ? [node.left, node.right] : [];
}

/** The operands that `node` hands on, chooses between or adds up; none for any other expression. */
export const handedOnOperands = (node: ts.Expression): readonly ts.Expression[] =>
  yieldsOperandOrSum(node) ? [node.left, node.right] : chosenOperands(node);

/** The expressions one of which gives `value`, under its operators that pass an operand on; else `value` itself. */
export function answeringOperands(value: ts.Expression): readonly ts.Expression[] {
  const node = skipOuterExpressions(value);
  const operands = chosenOperands(node);
  return operands.length > 0 ? operands.flatMap(answeringOperands) : [node];
}
