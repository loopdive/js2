// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Where a number out of a number vector or (#8886) a number buffer is typed.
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
import { everyReturn } from "../functions/function-returns.js";
import { asVal, irDynamic, type IrValueId } from "../nodes.js";
import { isNumberFact } from "./proven-numbers.js";
import type { SourceNumberVectors } from "./source-number-vectors.js";
import { answeringFunction } from "./vector-method-calls.js";

/** The resolver question about such a number. */
export interface VectorNumberResolver {
  /** The value comes out of a number vector or buffer, and its user may take any value. */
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
  readonly vectors: Pick<SourceNumberVectors, "holdsNumbers" | "isNumber" | "onlyHoldsNumbers" | "isInPlace">;
  /** The value is read out of a number vector or buffer. The answer never changes. */
  readonly readsNumber: (value: ts.Expression) => boolean;
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  /** The source function `call` surely calls. */
  readonly calleeOf: (call: ts.CallExpression) => ts.FunctionDeclaration | undefined;
  readonly parameterIsDynamic: (declaration: ts.SignatureDeclaration, parameter: ts.ParameterDeclaration) => boolean;
  /** The variable is a global of a typed home. */
  readonly isTypedGlobal: (declaration: ts.VariableDeclaration) => boolean;
  /** The name is the realm's own global, which no code replaces. */
  readonly isPristineGlobal: (name: ts.Identifier) => boolean;
}

/** The value comes out of a number vector or buffer, and its user may take any value. */
export function vectorNumberStaysDynamic(program: VectorNumberProgram): (expression: ts.Expression) => boolean {
  const isVectorNumber = vectorNumberFlow(program);
  const goesToNumber = numberUsers(program);
  return (expression) => {
    const node = skipOuterExpressions(expression);
    return isVectorNumber(node) && !goesToNumber(node);
  };
}

/** What hands out values: a variable the ones it is given, a function the ones it returns. */
type Place = ts.VariableDeclaration | ts.FunctionDeclaration;
type Source = ts.Expression | Place;

/** Whether a value may be a number out of a vector, passed on by operators, variables and function results. */
function vectorNumberFlow({
  oracle,
  readsNumber,
  otherWrites,
  calleeOf,
}: VectorNumberProgram): (expression: ts.Expression) => boolean {
  const answers = new Map<ts.Node, boolean>();
  const isPlace = (node: Source): node is Place => ts.isVariableDeclaration(node) || ts.isFunctionDeclaration(node);
  const valuesOf = (place: Place): readonly ts.Expression[] => {
    const values: ts.Expression[] = [];
    if (ts.isFunctionDeclaration(place)) {
      everyReturn(place.body!, (value) => {
        if (value) values.push(value);
        return true;
      });
      return values;
    }
    if (place.initializer) values.push(place.initializer);
    const writes = ts.isIdentifier(place.name) ? otherWrites(place.name) : undefined;
    for (const write of writes ?? []) if (write.kind === "value") values.push(write.expr);
    return values;
  };
  /** Where the value of `node` comes from: the operands it may be, the variable it reads or the function it calls. */
  const sourcesOf = (node: ts.Expression): readonly (Source | undefined)[] => {
    if (ts.isIdentifier(node)) return [oracle.variableDeclarationOf(node)];
    if (ts.isCallExpression(node)) return [calleeOf(node)];
    if (ts.isConditionalExpression(node)) return [node.whenTrue, node.whenFalse];
    if (yieldsRight(node)) return [node.right];
    return yieldsOperandOrSum(node) ? [node.left, node.right] : [];
  };
  return (expression) => {
    // Everything met, with what led to it. The map grows while it is walked: a flow may pass through any number of
    // functions.
    const met = new Map<Source, Source | undefined>([[expression, undefined]]);
    for (const [node] of met) {
      const known = answers.get(node);
      if (known === false) continue;
      if (known || (!isPlace(node) && readsNumber(node))) {
        for (let at: Source | undefined = node; at; at = met.get(at)) answers.set(at, true);
        return true;
      }
      for (const source of isPlace(node) ? valuesOf(node) : sourcesOf(skipOuterExpressions(node)))
        if (source && !met.has(source)) met.set(source, node);
    }
    for (const node of met.keys()) answers.set(node, false);
    return false;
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
    (ts.isIdentifier(variable.name) && isNumberFact(oracle.typeFactOf(variable.name)) && isTypedGlobal(variable));
  const storesNumber = (target: ts.Expression): boolean => {
    const node = skipOuterExpressions(target);
    if (ts.isElementAccessExpression(node)) return vectors.holdsNumbers(node.expression);
    const declaration = ts.isIdentifier(node) ? oracle.valueDeclarationOf(node) : undefined;
    if (!declaration) return false;
    if (ts.isParameter(declaration)) return isTyped(declaration) && isNumberFact(oracle.typeFactOf(declaration.name));
    return ts.isVariableDeclaration(declaration) && holdsNumbers(declaration);
  };
  const isTyped = (parameter: ts.ParameterDeclaration): boolean =>
    !parameter.dotDotDotToken && !parameterIsDynamic(parameter.parent, parameter);
  const goesToNumber = (value: ts.Expression): boolean => {
    const user = value.parent;
    if (ts.isExpression(user) && skipOuterExpressions(user) !== user) return goesToNumber(user);
    if (isDiscardedValue(value) || isCondition(value) || ts.isPrefixUnaryExpression(user)) return true;
    // (#8537) The method takes the answer for a number, or for its truth.
    if (vectors.isInPlace(answeringFunction(value))) return true;
    if (ts.isVariableDeclaration(user)) return holdsNumbers(user);
    if (ts.isReturnStatement(user)) return returnsNumbers(enclosingFunction(user));
    if (ts.isConditionalExpression(user)) return isNumberGoingToNumber(user);
    if (ts.isElementAccessExpression(user)) return vectors.holdsNumbers(user.expression);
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
  const returnsNumbers = (fn: ReturnType<typeof enclosingFunction>): boolean =>
    fn !== undefined &&
    ts.isFunctionDeclaration(fn) &&
    ts.isSourceFile(fn.parent) &&
    everyReturn(fn.body!, (value) => value !== undefined && vectors.isNumber(value));
  const takesNumberArgument = (call: ts.CallExpression, argument: ts.Expression): boolean => {
    const { expression: callee, arguments: args } = call;
    if (ts.isPropertyAccessExpression(callee)) {
      const { expression: receiver } = callee;
      const isMath = ts.isIdentifier(receiver) && receiver.text === "Math" && isPristineGlobal(receiver);
      return isMath || vectors.holdsNumbers(receiver);
    }
    const declaration = calleeOf(call);
    const parameter = args.some(ts.isSpreadElement) ? undefined : declaration?.parameters[args.indexOf(argument)];
    return parameter !== undefined && isTyped(parameter);
  };
  return goesToNumber;
}
