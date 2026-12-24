// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8993) What the NaN in a number out of memory of numbers may be: the `undefined` of a missing element, or NaN itself.
 * As a key the two differ. `X[NaN]` is no element and no property of a typed array, and `X[undefined]` is the property
 * "undefined", which a store creates and a read finds. So a key that may be missing has to be one that is NaN for no
 * other reason.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, skipOuterExpressions, storedValue } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { someYieldedValue } from "../analysis/carrier-expression.js";
import { numericLiteralValue } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  compoundStepOperator,
  isBitwiseOperator,
  numberCompoundBinaryOperator,
} from "../analysis/operand-admissibility.js";
import { reachingWrites } from "../analysis/reaching-writes.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import { isUpdate } from "./number-consumers.js";
import type { InitializedLocal } from "./proven-numbers.js";

export interface MissingNumberProgram {
  readonly oracle: TypeOracle;
  readonly solved: FixpointQuestions;
  readonly isInitializedLocal: (declaration: ts.VariableDeclaration) => declaration is InitializedLocal;
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  readonly findsElement: (read: ts.ElementAccessExpression) => boolean;
  /** An element there is may be NaN or infinite, or a property a store under a missing key made may be NaN. */
  readonly mayHoldNonFinite: (array: ts.Expression) => boolean;
}

export interface MissingNumbers {
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
  /** The number may be NaN, and not for a missing element. */
  readonly mayBeNaN: (value: ts.Expression) => boolean;
}

export function missingNumbers(program: MissingNumberProgram): MissingNumbers {
  const { oracle, solved, isInitializedLocal, otherWrites, findsElement, mayHoldNonFinite } = program;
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
      // Any other variable with a number in it takes no value that may be missing.
      return localOf(node) ? readsMissing(node as ts.Identifier) : vectorMethodCall(node)?.method.result === "element";
    });
  const readsMissing = reads(mayBeMissing);
  const mayBeNaN = (value: ts.Expression): boolean =>
    someYieldedValue(skipOuterExpressions(value), (yielded) => {
      const node = skipOuterExpressions(yielded);
      if (staticIntegerRange({ oracle }, node) || numericLiteralValue(node) !== undefined) return false;
      if (isNegation(node)) return makesNaN(node.operand);
      if (ts.isElementAccessExpression(node)) return mayHoldNonFinite(node.expression);
      const operation = numberOperation(node);
      if (operation) return operationMayBeNaN(operation);
      return !localOf(node) || readsNaN(node as ts.Identifier);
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
    if (ts.isElementAccessExpression(node)) return !mayHoldNonFinite(node.expression);
    return Number.isFinite(numericLiteralValue(node)) || staticIntegerRange({ oracle }, node) !== undefined;
  };
  const readsNaN = reads(mayBeNaN);
  return { mayBeMissing, mayBeNaN };
}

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
  return { operator: numberCompoundBinaryOperator(operatorToken.kind) ?? operatorToken.kind, left, right };
}

const isNegation = (node: ts.Expression): node is ts.PrefixUnaryExpression =>
  ts.isPrefixUnaryExpression(node) && node.operator === ts.SyntaxKind.MinusToken;

/** A literal that is neither zero, which makes NaN of an infinite number, nor infinite. */
function isFactor(value: ts.Expression): boolean {
  const literal = numericLiteralValue(value);
  return literal !== undefined && literal !== 0 && Number.isFinite(literal);
}
