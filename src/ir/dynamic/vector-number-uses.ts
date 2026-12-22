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
import { isCondition, isDiscardedValue } from "../analysis/i32-slots.js";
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

/** The value comes out of a number vector, and its user may take any value. */
export function vectorNumberStaysDynamic(program: VectorNumberProgram): (expression: ts.Expression) => boolean {
  const isVectorNumber = vectorNumberFlow(program);
  const goesToNumber = numberUsers(program);
  return (expression) => {
    const node = skipOuterExpressions(expression);
    return isVectorNumber(node) && !goesToNumber(node);
  };
}

/** Whether a value may be a number out of a vector, passed on by operators, variables and function results. */
function vectorNumberFlow({
  oracle,
  vectors,
  otherWrites,
  calleeOf,
}: VectorNumberProgram): (expression: ts.Expression) => boolean {
  const answers = new Map<ts.Node, boolean>();
  /** Some value that `place` hands out satisfies `predicate`. */
  const holdsSome = (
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
  /** Some value that `node` passes on satisfies `predicate`. */
  const passesSome = (node: ts.Expression, predicate: (value: ts.Expression) => boolean): boolean => {
    if (yieldsRight(node)) return predicate(node.right);
    if (yieldsOperandOrSum(node)) return predicate(node.left) || predicate(node.right);
    if (ts.isConditionalExpression(node)) return predicate(node.whenTrue) || predicate(node.whenFalse);
    const place = ts.isIdentifier(node)
      ? oracle.variableDeclarationOf(node)
      : ts.isCallExpression(node)
        ? calleeOf(node)
        : undefined;
    return place !== undefined && reaches(place, () => holdsSome(place, predicate));
  };
  let visited = new Set<ts.Node>();
  const reaches = (node: ts.Node, search: () => boolean): boolean => {
    const known = answers.get(node);
    if (known !== undefined || visited.has(node)) return known === true;
    visited.add(node);
    const found = search();
    if (found) answers.set(node, true);
    return found;
  };
  const visit = (expression: ts.Expression): boolean => {
    const node = skipOuterExpressions(expression);
    return reaches(node, () => vectors.readsNumber(node) || passesSome(node, visit));
  };
  return (expression) => {
    // Asking for a vector may ask here again: every question has its own search.
    const outer = visited;
    visited = new Set();
    const found = visit(expression);
    // A search that ends without a vector has followed everything it met to its end.
    if (!found) for (const node of visited) answers.set(node, false);
    visited = outer;
    return found;
  };
}

/** Whether the user of a value takes a number. Fail-closed: a user this does not name may take any value. */
function numberUsers({
  oracle,
  vectors,
  calleeOf,
  parameterIsDynamic,
  isTypedGlobal,
  isPristineGlobal,
}: VectorNumberProgram): (value: ts.Expression) => boolean {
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
  const isNumberGoingToNumber = (value: ts.Expression): boolean => goesToNumber(value) && vectors.isNumber(value);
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
  return goesToNumber;
}
