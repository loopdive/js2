// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) What the NaN in a number out of memory of numbers may be: the `undefined` of a missing element, or NaN itself.
 * As a key the two differ. `X[NaN]` is no element and no property of a typed array, and `X[undefined]` is the property
 * "undefined", which a store creates and a read finds. So a key that may be missing is a number only if it is NaN for no
 * other reason; if it may be both it stays the dynamic value (#9148). (#10104) So does the operand of an equality:
 * {@link areComparable}.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, skipOuterExpressions, storedValue } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { someYieldedValue, yieldsEitherOperand, yieldsUndefinedLeft } from "../analysis/carrier-expression.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  appliedOperator,
  compoundStepOperator,
  isBitwiseOperator,
  isUpdate,
} from "../analysis/operand-admissibility.js";
import { reachingWrites } from "../analysis/reaching-writes.js";
import { staticIntegerRange, type StaticIntegerRangeContext } from "../analysis/static-numeric-range.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import { type CallsInSight, calledFunction, type NamedFunction, passedArguments } from "../functions/calls-in-sight.js";
import { returnedExpressions } from "../functions/function-body-shape.js";
import type { InitializedLocal } from "./proven-numbers.js";

export interface MissingNumberProgram {
  readonly oracle: Pick<TypeOracle, "aliasedValueDeclarationOf" | "valueDeclarationOf" | "variableDeclarationOf">;
  readonly ranges: StaticIntegerRangeContext;
  readonly solved: FixpointQuestions;
  readonly isInitializedLocal: (declaration: ts.VariableDeclaration) => declaration is InitializedLocal;
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  readonly calls: () => CallsInSight;
  readonly findsElement: (read: ts.ElementAccessExpression) => boolean;
  /** It may read an element that is NaN or infinite, or a property NaN that a store under a missing key made. */
  readonly mayReadNonFinite: (read: ts.ElementAccessExpression) => boolean;
}

export interface MissingNumbers {
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  /** The number may be NaN, and not for a missing element. */
  readonly mayBeNaN: (value: ts.Expression) => boolean;
}

/** Two missing elements are equal, and two NaN are not. Whether the numbers show which of the two they are. */
export const areComparable = (
  { mayBeMissing, mayBeNaN }: MissingNumbers,
  value: ts.Expression,
  other: ts.Expression,
): boolean => !mayBeMissing(value) || !mayBeMissing(other) || (!mayBeNaN(value) && !mayBeNaN(other));

export function missingNumbers(program: MissingNumberProgram): MissingNumbers {
  const { oracle, ranges, solved, isInitializedLocal, otherWrites, findsElement, mayReadNonFinite, calls } = program;
  const writesSeenBy = new Map<InitializedLocal, ReturnType<typeof reachingWrites>>();
  /** The writes of `local` that `read` may see. */
  const seenWrites = (local: InitializedLocal, writes: readonly IdentifierWrite[], read: ts.Identifier) => {
    let seenBy = writesSeenBy.get(local);
    if (!seenBy) {
      const targets = writes.map(({ target }) => target);
      seenBy = reachingWrites(local, targets, (name) => oracle.variableDeclarationOf(name) === local);
      writesSeenBy.set(local, seenBy);
    }
    return seenBy(read);
  };
  /** Some value `name` may read out of its local answers `asked`. */
  const reads = (asked: (value: ts.Expression) => boolean) =>
    solved((name: ts.Identifier): boolean => {
      const local = localOf(name)!;
      const writes = otherWrites(local.name);
      if (!writes) return true;
      const seen = seenWrites(local, writes, name);
      const stores = writes.filter(({ target }) => seen.has(target)).map(writtenValue);
      if (seen.has(local.name)) stores.push(local.initializer);
      return stores.some((value) => value === undefined || asked(value));
    });
  const localOf = (node: ts.Expression): InitializedLocal | undefined => {
    const variable = ts.isIdentifier(node) ? oracle.variableDeclarationOf(node) : undefined;
    return variable && isInitializedLocal(variable) ? variable : undefined;
  };
  const mayBeMissing = (value: ts.Expression): boolean =>
    someYieldedValue(skipOuterExpressions(value), (yielded) => {
      const node = skipOuterExpressions(yielded);
      if (ts.isElementAccessExpression(node)) return !findsElement(node);
      if (yieldsEitherOperand(node))
        return (yieldsUndefinedLeft(node) && mayBeMissing(node.left)) || mayBeMissing(node.right);
      if (localOf(node)) return readsMissing(node as ts.Identifier);
      if (vectorMethodCall(node)?.method.result === "element") return true;
      const variable = ts.isIdentifier(node) ? oracle.valueDeclarationOf(node) : undefined;
      if (variable) return holdsMissing(variable);
      // Any other call that answers a number gives no value that may be missing.
      const fn = calleeOf(node);
      return fn !== undefined && answersMissing(fn);
    });
  const readsMissing = reads(mayBeMissing);
  const holdsMissing = solved(
    (variable: ts.Declaration): boolean =>
      valuesOf(variable)?.some((value) => value !== undefined && mayBeMissing(value)) === true,
  );
  const mayBeNaN = (value: ts.Expression): boolean =>
    someYieldedValue(skipOuterExpressions(value), (yielded) => {
      const node = skipOuterExpressions(yielded);
      if (staticIntegerRange(ranges, node) || numericLiteralValue(node) !== undefined) return false;
      if (isNegation(node)) return makesNaN(node.operand);
      if (ts.isElementAccessExpression(node)) return mayReadNonFinite(node);
      const operation = numberOperation(node);
      if (operation) return operationMayBeNaN(operation);
      if (localOf(node)) return readsNaN(node as ts.Identifier);
      const variable = ts.isIdentifier(node) ? oracle.valueDeclarationOf(node) : undefined;
      if (variable) return holdsNaN(variable);
      const fn = calleeOf(node);
      return fn === undefined || answersNaN(fn);
    });
  /** (#9049) An operand that is missing makes NaN too. So do two infinite ones, unless one is known to be finite. */
  const operationMayBeNaN = ({ operator, left, right }: NumberOperation): boolean => {
    if (isBitwiseOperator(operator)) return false;
    if (makesNaN(left) || makesNaN(right)) return true;
    switch (operator) {
      case ts.SyntaxKind.PlusToken:
      case ts.SyntaxKind.MinusToken:
        return !isBounded(left) && !isBounded(right);
      case ts.SyntaxKind.AsteriskToken:
        return !isFactor(left) && !isFactor(right) && !(isBounded(left) && isBounded(right));
      case ts.SyntaxKind.PercentToken:
        return !isBounded(left) || !isFactor(right);
      default:
        return true;
    }
  };
  const makesNaN = (operand: ts.Expression): boolean => mayBeMissing(operand) || mayBeNaN(operand);
  /** The operand, which makes no NaN itself, is finite. */
  const isBounded = (operand: ts.Expression): boolean => {
    const node = skipOuterExpressions(operand);
    if (ts.isElementAccessExpression(node)) return !mayReadNonFinite(node);
    return Number.isFinite(numericLiteralValue(node)) || staticIntegerRange(ranges, node) !== undefined;
  };
  const readsNaN = reads(mayBeNaN);
  const calleeOf = (node: ts.Expression): NamedFunction | undefined =>
    ts.isCallExpression(node)
      ? calledFunction(node, calls(), (name) => oracle.aliasedValueDeclarationOf(name))
      : undefined;
  const answers = (asked: (value: ts.Expression) => boolean) =>
    solved((fn: NamedFunction): boolean => returnedExpressions(fn)?.some(asked) !== false);
  const answersMissing = answers(mayBeMissing);
  const answersNaN = answers(mayBeNaN);
  /** (#9121) What the parameter or variable is given, `undefined` for a store that no one expression says. */
  const valuesOf = (variable: ts.Declaration): readonly (ts.Expression | undefined)[] | undefined => {
    const given = ts.isParameter(variable) ? passedArguments(variable, calls()) : initialValue(variable);
    const { name } = variable as ts.NamedDeclaration;
    const written = name && ts.isIdentifier(name) ? otherWrites(name) : undefined;
    return given && written && [...given, ...written.map(writtenValue)];
  };
  const holdsNaN = solved(
    (variable: ts.Declaration): boolean =>
      valuesOf(variable)?.every((value) => value !== undefined && !mayBeNaN(value)) !== true,
  );
  return { mayBeMissing, mayBeNaN };
}

const initialValue = (variable: ts.Declaration): readonly ts.Expression[] | undefined =>
  ts.isVariableDeclaration(variable) && variable.initializer ? [variable.initializer] : undefined;

/** What the write stores, if one expression says it. */
const writtenValue = (write: IdentifierWrite): ts.Expression | undefined =>
  write.kind === "value" ? write.expr : write.kind === "numeric" ? storedValue(write.target) : undefined;

interface NumberOperation {
  readonly operator: ts.SyntaxKind;
  readonly left: ts.Expression;
  readonly right: ts.Expression;
}

const ONE = ts.factory.createNumericLiteral(1);

/** `a op b`, `a op= b`, `a++`. */
function numberOperation(node: ts.Expression): NumberOperation | undefined {
  if (isUpdate(node)) return { operator: compoundStepOperator(node.operator), left: node.operand, right: ONE };
  if (!ts.isBinaryExpression(node)) return undefined;
  const { left, operatorToken, right } = node;
  return { operator: appliedOperator(operatorToken.kind), left, right };
}

const isNegation = (node: ts.Expression): node is ts.PrefixUnaryExpression =>
  ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken;

/** A literal that is neither zero, which makes NaN of an infinite number, nor infinite. */
function isFactor(value: ts.Expression): boolean {
  const literal = numericLiteralValue(value);
  return literal !== undefined && literal !== 0 && Number.isFinite(literal);
}
