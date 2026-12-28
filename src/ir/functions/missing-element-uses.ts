// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8968) Whether a function can tell a missing element from the number NaN in a parameter. `number-parameters.ts` asks
 * before the program has its types; `number-consumers.ts` asks the like of one value of the typed program.
 */
import {
  isNumericCompoundAssignment,
  isStoreTarget,
  outermostParenthesized,
  skipOuterExpressions,
} from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isCondition, isDiscardedValue } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { SUMS } from "../analysis/number-operations.js";
import { isBehindNumberTest } from "../analysis/number-tests.js";
import { isEqualityOperator, isNumericReaderOperator } from "../analysis/operand-admissibility.js";
import { areComparable, type MissingNumbers } from "../dynamic/missing-numbers.js";
import { answeringFunction } from "../dynamic/vector-method-calls.js";
import { type CallsInSight, calledFunction } from "./calls-in-sight.js";
import { enclosingFunction } from "./function-declaration-values.js";

export interface MissingElementProgram extends MissingNumbers {
  readonly solved: FixpointQuestions;
  readonly calls: CallsInSight;
  readonly declarationOf: (name: ts.Identifier) => ts.Declaration | undefined;
  /** A call of the built-in `Math`, which applies ToNumber to each argument. */
  readonly isMathCall: (call: ts.CallExpression) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  readonly isNumberOrMissing: (value: ts.Expression) => boolean;
  /** (#9091) The store into the element applies ToNumber. */
  readonly storesNumber: (target: ts.Expression) => boolean;
  /** The array is a typed one, and has no property "undefined", its own or inherited. */
  readonly lacksUndefinedProperty: (array: ts.Expression) => boolean;
  readonly isNumberHolder: (holder: Holder) => boolean;
}

type Holder = ts.ParameterDeclaration | ts.VariableDeclaration;

/**
 * Some use of the parameter tells `undefined` from NaN: it does more than apply ToNumber to it, ask its truth, read an
 * element by it or compare it. A local that takes the parameter, and what a function answers with it, have its uses.
 */
export function missingShown(program: MissingElementProgram): (parameter: ts.ParameterDeclaration) => boolean {
  const { solved, calls, declarationOf, isMathCall, isNumberOrMissing, storesNumber, isNumberHolder } = program;
  const { lacksUndefinedProperty, isNumber, mayBeMissing } = program;
  const showsMissing = solved((holder: Holder): boolean => {
    const isHolder = (name: ts.Identifier): boolean => declarationOf(name) === holder;
    // Each store into a parameter is of a real number. A local may get a missing element after the test.
    const isTested = (use: ts.Identifier): boolean => ts.isParameter(holder) && isBehindNumberTest(use, isHolder);
    const shows = (node: ts.Node): boolean =>
      ts.isIdentifier(node) && node !== holder.name && isHolder(node)
        ? !isConverted(node) && !isTested(node)
        : forEachChild(node, shows) === true;
    // Another parameter's default is a use as well.
    return shows(enclosingFunction(holder)!);
  });
  const isConverted = (value: ts.Expression): boolean => {
    const use = outermostParenthesized(value);
    const user = use.parent;
    if (ts.isPrefixUnaryExpression(user) || ts.isPostfixUnaryExpression(user) || isCondition(use)) return true;
    if (ts.isVariableDeclaration(user)) return isConvertedInLocal(user);
    const fn = answeringFunction(use);
    if (fn) return !answerShown(fn);
    if (ts.isCallExpression(user)) return isConvertedArgument(user, use);
    // (#9107) Neither key names an element. A store makes the property `undefined` names.
    if (ts.isElementAccessExpression(user)) return !isStoreTarget(user) && lacksUndefinedProperty(user.expression);
    if (!ts.isBinaryExpression(user)) return false;
    const { left, right } = user;
    const { kind } = user.operatorToken;
    if (kind === ts.SyntaxKind.EqualsToken) return left === use || (isDiscardedValue(user) && takesNumber(left));
    const other = left === use ? right : left;
    if (SUMS.has(kind)) return isNumberOrMissing(other);
    if (isEqualityOperator(kind))
      return (
        isNumberOrMissing(other) &&
        areComparable(program, use, other) &&
        (!mayBeMissing(other) || isHeldAsNumber(other))
      );
    return isNumericReaderOperator(kind) || isNumericCompoundAssignment(kind);
  };
  /** A missing element is NaN in it too. A variable of another kind may hold `undefined`, which differs from that NaN. */
  const isHeldAsNumber = (value: ts.Expression): boolean =>
    isNumber(value) || ts.isElementAccessExpression(skipOuterExpressions(value));
  const answerShown = solved(
    (fn: ts.Declaration): boolean =>
      calls.get(fn)?.every((call) => isDiscardedValue(call) || isConverted(call)) !== true,
  );
  const takesNumber = (target: ts.Expression): boolean =>
    storesNumber(target) || (ts.isIdentifier(target) && isConvertedInLocal(declarationOf(target)));
  const isConvertedArgument = (call: ts.CallExpression, argument: ts.Expression): boolean =>
    // A parameter that holds a number has no call that spreads an array.
    isMathCall(call) ||
    isConvertedIn(calledFunction(call, calls, declarationOf)?.parameters[call.arguments.indexOf(argument)]);
  const isConvertedInLocal = (target: ts.Declaration | undefined): boolean =>
    target !== undefined &&
    ts.isVariableDeclaration(target) &&
    enclosingFunction(target) !== undefined &&
    isConvertedIn(target);
  const isConvertedIn = (holder: Holder | undefined): boolean =>
    holder !== undefined && isNumberHolder(holder) && !showsMissing(holder);
  return showsMissing;
}
