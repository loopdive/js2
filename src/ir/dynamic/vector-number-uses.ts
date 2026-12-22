// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Where a number out of a number vector is typed.
 *
 * Out of a realm array the same number is the dynamic value, and so is every place it goes to, which then holds
 * anything. Typed, it would give those places a slot for numbers only. So it is typed for a user known to take a number
 * (an operator that applies ToNumber, another vector, a local or a function result that holds nothing else), and stays
 * the dynamic value for every other one: the program then lowers as it does with a realm array.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { yieldsOperandOrSum, yieldsRight } from "../analysis/carrier-expression.js";
import { isDiscardedValue } from "../analysis/i32-slots.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import type { IrFunctionBuilder } from "../builder.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { everyReturn, someReturnedValue } from "../functions/function-returns.js";
import { asVal, irDynamic, type IrValueId } from "../nodes.js";
import type { SourceNumberVectors } from "./source-number-vectors.js";

/** The resolver question about such a number. */
export interface VectorNumberResolver {
  /** The value comes out of a number vector, and its user may take any value. */
  vectorNumberStaysDynamic?(expression: ts.Expression): boolean;
}

/**
 * `value` of `expression` as its user takes it: a vector's number is boxed for a user that may take any value. The
 * value of `true || a.length` is no number, and its user reads it as before.
 */
export function vectorNumberForUser(
  value: IrValueId,
  expression: ts.Expression,
  { builder, resolver }: { readonly builder: IrFunctionBuilder; readonly resolver?: VectorNumberResolver },
): IrValueId {
  const isNumber = asVal(builder.typeOf(value))?.kind === "f64";
  return isNumber && resolver?.vectorNumberStaysDynamic?.(expression) ? builder.emitBox(value, irDynamic()) : value;
}

export interface VectorNumberProgram {
  readonly oracle: TypeOracle;
  readonly vectors: SourceNumberVectors;
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  /** The source function `call` surely calls. */
  readonly calleeOf: (call: ts.CallExpression) => ts.FunctionDeclaration | undefined;
  readonly parameterIsDynamic: (declaration: ts.FunctionDeclaration, parameter: ts.ParameterDeclaration) => boolean;
  /** The variable is a global of a typed home. */
  readonly isTypedGlobal: (declaration: ts.VariableDeclaration) => boolean;
  /** The name is the realm's own global, which no code replaces. */
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
}

export function vectorNumberStaysDynamic(program: VectorNumberProgram): (expression: ts.Expression) => boolean {
  const { oracle, vectors, otherWrites, calleeOf, parameterIsDynamic, isTypedGlobal, isPristineGlobal } = program;
  const fedPlaces = new Map<ts.Declaration, boolean>();

  const placeOf = (node: ts.Expression): ts.VariableDeclaration | ts.FunctionDeclaration | undefined =>
    ts.isIdentifier(node) ? oracle.variableDeclarationOf(node) : ts.isCallExpression(node) ? calleeOf(node) : undefined;
  /** Some value that goes to `place` satisfies `predicate`. */
  const receives = (
    place: ts.VariableDeclaration | ts.FunctionDeclaration,
    predicate: (value: ts.Expression) => boolean,
  ): boolean => {
    if (ts.isFunctionDeclaration(place)) return someReturnedValue(place.body!, predicate);
    const { name, initializer } = place;
    return (
      (initializer !== undefined && predicate(initializer)) ||
      (ts.isIdentifier(name) &&
        otherWrites(name)?.some((write) => write.kind === "value" && predicate(write.expr)) === true)
    );
  };
  /** The value may be a number out of a vector, passed on by the places in `seen`. */
  const isVectorNumber = (expression: ts.Expression, seen: Set<ts.Declaration>): boolean => {
    const passesOn = (value: ts.Expression): boolean => isVectorNumber(value, seen);
    const node = skipOuterExpressions(expression);
    if (vectors.readsNumber(node)) return true;
    if (yieldsRight(node)) return passesOn(node.right);
    if (yieldsOperandOrSum(node)) return passesOn(node.left) || passesOn(node.right);
    if (ts.isConditionalExpression(node)) return passesOn(node.whenTrue) || passesOn(node.whenFalse);
    const place = placeOf(node);
    if (place === undefined || seen.has(place)) return false;
    const known = fedPlaces.get(place);
    if (known !== undefined) return known;
    const first = seen.size === 0;
    seen.add(place);
    const fed = receives(place, passesOn);
    // Below another place the walk left out the ones already seen: only the first answer is the whole one.
    if (first) fedPlaces.set(place, fed);
    return fed;
  };

  /** The variable has a slot for numbers. A typed global gets its slot by its declared type. */
  const holdsNumbers = (variable: ts.VariableDeclaration): boolean =>
    vectors.onlyHoldsNumbers(variable) ||
    (ts.isIdentifier(variable.name) && oracle.typeFactOf(variable.name).kind === "number" && isTypedGlobal(variable));
  const storesNumber = (target: ts.Expression): boolean => {
    const node = skipOuterExpressions(target);
    if (ts.isElementAccessExpression(node)) return vectors.isVector(node.expression);
    const variable = ts.isIdentifier(node) ? oracle.variableDeclarationOf(node) : undefined;
    return variable !== undefined && holdsNumbers(variable);
  };
  /** The user of `value` takes a number. Fail-closed: a user this does not name may take any value. */
  const goesToNumber = (value: ts.Expression): boolean => {
    const user = value.parent;
    if (ts.isExpression(user) && skipOuterExpressions(user) !== user) return goesToNumber(user);
    if (isDiscardedValue(value) || isCondition(value) || ts.isPrefixUnaryExpression(user)) return true;
    if (ts.isVariableDeclaration(user)) return holdsNumbers(user);
    if (ts.isReturnStatement(user)) return returnsNumbers(enclosingFunction(user));
    if (ts.isConditionalExpression(user)) return isNumberGoingToNumber(user);
    if (ts.isElementAccessExpression(user)) return vectors.isVector(user.expression);
    if (ts.isCallExpression(user)) return takesNumberArgument(user, value);
    if (!ts.isBinaryExpression(user)) return false;
    const { left, operatorToken } = user;
    const operator = operatorToken.kind;
    if (operator === ts.SyntaxKind.CommaToken) return value === left || goesToNumber(user);
    if (operator === ts.SyntaxKind.EqualsToken) return storesNumber(left);
    if (yieldsOperandOrSum(user))
      return isAssignmentOperatorKind(operator) ? storesNumber(left) : isNumberGoingToNumber(user);
    return (
      isNumericReaderOperator(operator) ||
      isEqualityOperator(operator) ||
      isNumberCompoundAssignOperator(operator) ||
      operator === ts.SyntaxKind.AsteriskAsteriskToken
    );
  };
  const isNumberGoingToNumber = (value: ts.Expression): boolean => vectors.isNumber(value) && goesToNumber(value);
  const returnsNumbers = (fn: ts.FunctionLikeDeclaration | undefined): boolean =>
    fn !== undefined &&
    ts.isFunctionDeclaration(fn) &&
    ts.isSourceFile(fn.parent) &&
    everyReturn(fn.body!, (value) => value !== undefined && vectors.isNumber(value));
  const takesNumberArgument = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    const { expression: callee, arguments: args } = call;
    if (ts.isPropertyAccessExpression(callee)) {
      const { expression: receiver } = callee;
      const isMath = ts.isIdentifier(receiver) && receiver.text === "Math" && isPristineGlobal(receiver);
      return isMath || vectors.isVector(receiver);
    }
    const declaration = calleeOf(call);
    const parameter = args.some(ts.isSpreadElement) ? undefined : declaration?.parameters[args.indexOf(argument)];
    return parameter !== undefined && !parameter.dotDotDotToken && !parameterIsDynamic(declaration!, parameter);
  };

  return (expression) => {
    const node = skipOuterExpressions(expression);
    return isVectorNumber(node, new Set()) && !goesToNumber(node);
  };
}

/** Only the truth of the value is used. */
function isCondition(value: ts.Expression): boolean {
  const user = value.parent;
  if (ts.isForStatement(user) || ts.isConditionalExpression(user)) return user.condition === value;
  return ts.isIfStatement(user) || ts.isWhileStatement(user) || ts.isDoStatement(user);
}
