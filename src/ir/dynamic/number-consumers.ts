// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369, #8886) Who takes a missing element as the number NaN. Memory of numbers has no `undefined` to answer, so a
 * read that may find no element answers NaN: the same value once ToNumber is applied to it, a different one to
 * `=== undefined`, `typeof` or a copy.
 */
import { isPassedAsNumber } from "../../checker/declared-numbers.js";
import type { TypeOracle } from "../../checker/oracle.js";
import {
  isPlainAssignmentTarget,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isCondition } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import { enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { type InitializedLocal, isNumberFact } from "./proven-numbers.js";
import type { VectorMethodCalls } from "./vector-method-calls.js";

export interface NumberConsumption extends Pick<VectorMethodCalls, "answeredTo" | "argumentOf" | "isDiscarded"> {
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** The array is memory of numbers. */
  readonly holdsNumbers: (array: ts.Expression) => boolean;
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  /** Both operands of the equality are elements that differ from a missing one. */
  readonly tellsMissingApart: (equality: ts.BinaryExpression) => boolean;
}

export interface NumberConsumers {
  /** ToNumber is all the user of the value applies to it, or its truth: `undefined` and NaN agree. */
  readonly isConsumedAsNumber: (value: ts.Expression) => boolean;
  /** So does every user of the local. */
  readonly isLocalConsumedAsNumber: (local: InitializedLocal) => boolean;
}

export function numberConsumers(program: NumberConsumption): NumberConsumers {
  const { oracle, solved, isNumber, holdsNumbers, mayBeMissing, tellsMissingApart } = program;
  const { answeredTo, argumentOf, isDiscarded } = program;

  const isConsumedAsNumber = (consumed: ts.Expression): boolean => {
    const value = outermostParenthesized(consumed);
    const user = value.parent;
    // What a method answers for no element is `undefined` in its type too.
    if (!ts.isCallExpression(consumed) && !isNumberFact(oracle.typeFactOf(consumed))) return false;
    if (ts.isPrefixUnaryExpression(user)) return !isUpdate(user);
    const answered = answeredTo(value);
    if (answered !== undefined) return answered !== "number";
    if (isCondition(value)) return true;
    // A value stored into such an array: it reads it back as a number.
    if (ts.isCallExpression(user))
      return ["stored", "converted"].includes(argumentOf(value) as string) || isPassedAsNumber(value, oracle);
    // Neither key names an element. A store would create the property `undefined` names.
    if (ts.isElementAccessExpression(user))
      return user.argumentExpression === value && !isStoreTarget(user) && holdsNumbers(user.expression);
    if (!ts.isBinaryExpression(user)) return false;
    const operator = user.operatorToken.kind;
    const other = user.left === value ? user.right : user.left;
    // The assignment's own value is still the element.
    if (operator === ts.SyntaxKind.EqualsToken)
      return (
        user.right === value &&
        isDiscarded(user) &&
        ts.isElementAccessExpression(other) &&
        holdsNumbers(other.expression)
      );
    if (isNumberCompoundAssignOperator(operator)) return user.right === value && isNumber(other);
    // Two missing elements are equal; two NaN are not.
    if (isEqualityOperator(operator)) return tellsMissingApart(user) || (isNumber(other) && !mayBeMissing(other));
    return (operator === ts.SyntaxKind.PlusToken || isNumericReaderOperator(operator)) && isNumber(other);
  };

  const hasOtherUser = solved((local: InitializedLocal): boolean => {
    const isOtherUse = (node: ts.Node): boolean =>
      (ts.isIdentifier(node) &&
        node.text === local.name.text &&
        node !== local.name &&
        oracle.variableDeclarationOf(node) === local &&
        !isUpdateOf(node) &&
        !isConsumedAsNumber(node)) ||
      forEachChild(node, isOtherUse) === true;
    return isOtherUse(enclosingFunctionBody(local)!);
  });
  /** The use stores into the local, and reads no more than ToNumber of it. */
  const isUpdateOf = (name: ts.Identifier): boolean => {
    const user = name.parent;
    if (isPlainAssignmentTarget(name) || isUpdate(user)) return true;
    return (
      ts.isBinaryExpression(user) &&
      user.left === name &&
      isNumberCompoundAssignOperator(user.operatorToken.kind) &&
      isNumber(user.right)
    );
  };

  return { isConsumedAsNumber, isLocalConsumedAsNumber: (local) => !hasOtherUser(local) };
}

/**
 * The number may stand for a missing element: a read that may find none, (#8537) what a method answers for an empty
 * array, or a local that got its value from one.
 */
export function mayBeMissingElement(
  value: ts.Expression,
  oracle: TypeOracle,
  findsElement: (read: ts.ElementAccessExpression) => boolean,
): boolean {
  const node = skipOuterExpressions(value);
  const given = ts.isIdentifier(node) ? oracle.variableDeclarationOf(node)?.initializer : undefined;
  const read = given ? skipOuterExpressions(given) : node;
  if (ts.isElementAccessExpression(read)) return !findsElement(read);
  return vectorMethodCall(read)?.method.result === "element";
}

/** `v++`, `--v`. */
export function isUpdate(node: ts.Node): boolean {
  return (
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
  );
}
