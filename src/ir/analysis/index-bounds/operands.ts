// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9238) The operands of an expression, and the place at which claims about their variables have to hold. */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { ts } from "../../../ts-api.js";
import { isInside } from "../loop-shape.js";
import { stepOf } from "../update-step.js";
import type { Change } from "./changes.js";
import { type Claim, type Holds, type Quantity, quantitiesOf, slackBefore } from "./claims.js";
import type { ValueClaims } from "./values.js";

export interface Operand {
  readonly value: ts.Expression;
  readonly offset: number;
  readonly holds: Holds;
}

/** What the walk through the code answers. */
export interface Walk {
  readonly changesOf: (quantity: Quantity) => readonly Change[] | undefined;
  readonly isChangedIn: (node: ts.Node, claim: Claim) => boolean;
  readonly holdsBefore: (node: ts.Node, claim: Claim) => boolean;
  readonly holdsAfter: (node: ts.Node, claim: Claim) => boolean;
}

export interface Operands {
  /** The operand `expression` of `user`, which has evaluated the operands behind it too. */
  readonly operandOf: (expression: ts.Expression, user?: ts.Node) => Operand;
  /** The value a change stores. That of `v += w` is itself, computed from the old `v`. */
  readonly storedBy: (change: Change & { readonly kind: "value" }) => Operand;
  readonly isInteger: (operand: Operand) => boolean;
  /** `operand <= quantity + slack` */
  readonly isAtMost: (operand: Operand, quantity: Quantity, slack: number) => boolean;
  /** `quantity <= operand + slack` */
  readonly isAtLeast: (operand: Operand, quantity: Quantity, slack: number) => boolean;
}

export function operands(values: ValueClaims, { changesOf, isChangedIn, holdsBefore, holdsAfter }: Walk): Operands {
  const operandOf = (expression: ts.Expression, user: ts.Node = expression): Operand => {
    const node = skipOuterExpressions(expression);
    const isChangedLater = (claim: Claim): boolean =>
      quantitiesOf(claim).some(
        (quantity) =>
          changesOf(quantity)?.some(
            (change) => change.node !== user && change.node.pos >= expression.end && isInside(change.node, user),
          ) !== false,
      );
    const step = stepOf(node);
    if (step !== undefined)
      return {
        value: (node as ts.PrefixUnaryExpression | ts.PostfixUnaryExpression).operand,
        // `v++` is `v - 1` once it has been evaluated.
        offset: ts.isPostfixUnaryExpression(node) ? -step : 0,
        holds: (claim) => !isChangedLater(claim) && holdsAfter(node, claim),
      };
    return {
      value: node,
      offset: 0,
      holds: (claim) => !isChangedLater(claim) && !isChangedIn(node, claim) && holdsBefore(expression, claim),
    };
  };
  const storedBy = ({ node, value }: Change & { readonly kind: "value" }): Operand =>
    node === value
      ? {
          value,
          offset: 0,
          holds: (claim) =>
            ts.forEachChild(node, (part) => isChangedIn(part, claim)) !== true && holdsBefore(node, claim),
        }
      : operandOf(value);
  const isInteger = ({ value, holds }: Operand): boolean => values.isInteger(value, holds);
  /** `v++` may have rounded a fraction. */
  const isExact = (operand: Operand): boolean => operand.offset === 0 || isInteger(operand);
  const isAtMost = (operand: Operand, quantity: Quantity, slack: number): boolean =>
    values.isAtMost(operand.value, quantity, slackBefore(slack, operand.offset), operand.holds) && isExact(operand);
  const isAtLeast = (operand: Operand, quantity: Quantity, slack: number): boolean =>
    values.isAtLeast(operand.value, quantity, slackBefore(slack, -operand.offset), operand.holds) && isExact(operand);
  return { operandOf, storedBy, isInteger, isAtMost, isAtLeast };
}
