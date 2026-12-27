// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369, #8886) Who takes a missing element as the number NaN. Memory of numbers has no `undefined` to answer, so a
 * read that may find no element answers NaN: the same value once ToNumber is applied to it, a different one to
 * `=== undefined`, `typeof` or a copy.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import {
  isPlainAssignmentTarget,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { isPassedAsProven } from "../../shared/passed-as-proven.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isCondition } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import type { CallsInSight } from "../functions/calls-in-sight.js";
import { enclosingFunctionBody } from "../functions/function-declaration-values.js";
import type { MissingNumbers } from "./missing-numbers.js";
import { type InitializedLocal, isNumberFact } from "./proven-numbers.js";
import { answeringFunction, type VectorMethodCalls } from "./vector-method-calls.js";

export interface NumberConsumption
  extends MissingNumbers, Pick<VectorMethodCalls, "answeredTo" | "argumentOf" | "isDiscarded"> {
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isNumber: (value: ts.Expression) => boolean;
  readonly isInitializedLocal: (declaration: ts.VariableDeclaration) => declaration is InitializedLocal;
  readonly onlyHoldsNumbers: (local: InitializedLocal) => boolean;
  /** The array is memory of numbers. */
  readonly holdsNumbers: (array: ts.Expression) => boolean;
  /** The array is one that keeps apart what a store under a missing key would make a property of it. */
  readonly isBuffer: (array: ts.Expression) => boolean;
  readonly calls: () => CallsInSight;
  /** Both operands of the equality are elements that differ from a missing one. */
  readonly tellsMissingApart: (equality: ts.BinaryExpression) => boolean;
  /** (#9127) The call takes each of its arguments for a number, or drops it. */
  readonly convertsArguments: (call: ts.CallExpression) => boolean;
  /** The access may read or store the property "undefined" of such an array. */
  readonly mayNameProperty: (access: ts.ElementAccessExpression) => boolean;
}

/**
 * Whether ToNumber is all the user of a value applies to it, or its truth: `undefined` and NaN agree. (#8993) A local
 * that takes the value is such a user if all of its own are, (#9121) and so is a function that answers it if every call
 * of it is.
 */
export function numberConsumers(program: NumberConsumption): (value: ts.Expression) => boolean {
  const { oracle, solved, isNumber, holdsNumbers, mayBeMissing, mayBeNaN, tellsMissingApart } = program;
  const { answeredTo, argumentOf, convertsArguments, isDiscarded, isBuffer } = program;
  const { isInitializedLocal, onlyHoldsNumbers, calls, mayNameProperty } = program;

  const isConsumedAsNumber = (consumed: ts.Expression): boolean => {
    const value = outermostParenthesized(consumed);
    const user = value.parent;
    // What a call answers, or an element that is not there, may be `undefined` in its type too.
    const isRead = ts.isCallExpression(consumed) || ts.isElementAccessExpression(consumed);
    if (!isRead && !isNumberFact(oracle.typeFactOf(consumed))) return false;
    const local = localTaking(value);
    if (local) return onlyHoldsNumbers(local) && !hasOtherUser(local);
    if (ts.isPrefixUnaryExpression(user)) return !isUpdate(user);
    // An arm that is the dynamic value makes the conditional one, and NaN then is no missing element.
    if (ts.isConditionalExpression(user) && user.condition !== value) return isNumber(user) && isConsumedAsNumber(user);
    const answered = answeredTo(value);
    if (answered !== undefined) return answered !== "number";
    if (isCondition(value)) return true;
    const fn = answeringFunction(value);
    if (fn) return !answersOtherUser(fn);
    // A value stored into such an array: it reads it back as a number.
    if (ts.isCallExpression(user))
      return (
        ["stored", "converted"].includes(argumentOf(value) as string) ||
        isPassedAsProven(value, oracle) ||
        convertsArguments(user)
      );
    // Neither key names an element, but a store creates the property `undefined` names.
    if (ts.isElementAccessExpression(user))
      return (
        user.argumentExpression === value &&
        (isStoreTarget(user) ? isBuffer : holdsNumbers)(user.expression) &&
        !isAmbiguousFor(user, value)
      );
    if (!ts.isBinaryExpression(user)) return false;
    const operator = user.operatorToken.kind;
    const other = user.left === value ? user.right : user.left;
    // The assignment's own value is still the element.
    if (operator === ts.SyntaxKind.EqualsToken)
      return (
        user.right === value &&
        isDiscarded(user) &&
        ts.isElementAccessExpression(other) &&
        holdsNumbers(other.expression) &&
        !isAmbiguousFor(other, value)
      );
    if (isNumberCompoundAssignOperator(operator)) return user.right === value && isNumber(other);
    // Two missing elements are equal; two NaN are not.
    if (isEqualityOperator(operator)) {
      const tellsApart = !mayBeMissing(value) || !mayBeMissing(other) || (!mayBeNaN(value) && !mayBeNaN(other));
      return tellsMissingApart(user) || (isNumber(other) && tellsApart);
    }
    return (operator === ts.SyntaxKind.PlusToken || isNumericReaderOperator(operator)) && isNumber(other);
  };

  /**
   * (#9148) `value`, the key or what is stored, may be NaN and may be missing, which the property "undefined" keeps
   * apart.
   */
  const isAmbiguousFor = (access: ts.ElementAccessExpression, value: ts.Expression): boolean =>
    mayNameProperty(access) && mayBeMissing(value) && mayBeNaN(value);

  /** The local `value` goes to and nowhere else. */
  const localTaking = (value: ts.Expression): InitializedLocal | undefined => {
    const user = value.parent;
    let local = ts.isVariableDeclaration(user) ? user : undefined;
    if (ts.isBinaryExpression(user) && user.right === value && isPlainAssignmentTarget(user.left) && isDiscarded(user))
      local = ts.isIdentifier(user.left) ? oracle.variableDeclarationOf(user.left) : undefined;
    return local && isInitializedLocal(local) ? local : undefined;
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
  const answersOtherUser = solved(
    (fn: ts.Declaration): boolean =>
      calls()
        .get(fn)
        ?.every((call) => isDiscarded(call) || isConsumedAsNumber(call)) !== true,
  );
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

  return isConsumedAsNumber;
}

/** `v++`, `--v`. */
export function isUpdate(node: ts.Node): node is ts.PrefixUnaryExpression | ts.PostfixUnaryExpression {
  return (
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
  );
}
