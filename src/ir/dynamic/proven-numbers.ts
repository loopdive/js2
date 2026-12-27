// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Which values are numbers and nothing else, for the proof of number vectors (`source-number-vectors.ts`): the
 * checker says so and the value does not carry the dynamic value, or it is computed from such values, from elements of
 * vectors and from locals that only ever hold one.
 */
import type { TypeFact, TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { isLetOrConstDeclarationList } from "../../shared/var-declaration-lists.js";
import { handedOnOperands } from "../analysis/carrier-expression.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";

/** A function's own variable that no read sees before its initializer is stored. */
export type InitializedLocal = ts.VariableDeclaration & {
  readonly name: ts.Identifier;
  readonly initializer: ts.Expression;
};

/** A `let` or `const` with an initializer: unlike a `var`, it holds no `undefined` before that. */
export const isInitializedLexical = (variable: ts.VariableDeclaration): variable is InitializedLocal =>
  ts.isIdentifier(variable.name) &&
  variable.initializer !== undefined &&
  ts.isVariableDeclarationList(variable.parent) &&
  isLetOrConstDeclarationList(variable.parent);

export interface NumberSources {
  readonly oracle: TypeOracle;
  /** The value may be the dynamic value (`source-dynamic-provenance.ts`), whatever its user takes. */
  readonly carries: (expression: ts.Expression) => boolean;
  /**
   * The stores into a local other than its declaration's, or `undefined` when they are unknown or one always stores the
   * dynamic value.
   */
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  readonly isInitializedLocal: (declaration: ts.VariableDeclaration) => declaration is InitializedLocal;
  /**
   * `read` answers a number out of an array of numbers: an element, the `length`, (#8537) what a method answers, or a
   * parameter such a method hands one.
   */
  readonly readsNumber: (read: ts.Expression) => boolean;
  /** The fixpoint `carries` and `readsNumber` are answered by. */
  readonly solved: FixpointQuestions;
}

export interface ProvenNumbers {
  /** The value is a number, by its type alone. */
  readonly isTypedNumber: (value: ts.Expression) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** Every value the local ever holds is a number. */
  readonly onlyHoldsNumbers: (local: InitializedLocal) => boolean;
}

/** The type holds numbers and nothing else. The type of `test ? 1 : 0` is a union of two numbers. */
export const isNumberFact = (fact: TypeFact): boolean =>
  fact.kind === "number" ||
  (fact.kind === "union" && !fact.nullable && !fact.undefinable && fact.parts.every(isNumberFact));

/** The value is a number for the checker, and does not carry the dynamic value. */
export const typedNumbers =
  (oracle: TypeOracle, carries: NumberSources["carries"]) =>
  (value: ts.Expression): boolean =>
    isNumberFact(oracle.typeFactOf(value)) && !carries(value);

export function provenNumbers(sources: NumberSources): ProvenNumbers {
  const { oracle, carries, otherWrites, isInitializedLocal, readsNumber, solved } = sources;
  const isTypedNumber = typedNumbers(oracle, carries);
  // Settled per node: a value in a long sum is asked about once for every operand around it.
  const isNoNumber = solved((node: ts.Expression): boolean => !computesNumber(node));
  const isNumber = (value: ts.Expression): boolean => !isNoNumber(skipOuterExpressions(value));
  const computesNumber = (node: ts.Expression): boolean => {
    // What `pop` answers, or an element that is not there, may be `undefined` in its type, whoever asks for it.
    if (readsNumber(node)) return true;
    if (!isNumberFact(oracle.typeFactOf(node))) return false;
    if (isMemberRead(node)) return false;
    const operands = handedOnOperands(node);
    if (operands.length > 0) return operands.every(isNumber);
    const local = ts.isIdentifier(node) ? oracle.variableDeclarationOf(node) : undefined;
    return local && isInitializedLocal(local) ? onlyHoldsNumbers(local) : isTypedNumber(node);
  };
  const storesNumber = (store: IdentifierWrite): boolean =>
    store.kind === "numeric" || (store.kind === "value" && isNumber(store.expr));
  // The local's own type counts too: from-ast gives one the checker types `any` the dynamic value, whatever it holds.
  const holdsOther = solved(
    (local: InitializedLocal): boolean =>
      !isNumberFact(oracle.typeFactOf(local.name)) ||
      !isNumber(local.initializer) ||
      otherWrites(local.name)?.every(storesNumber) !== true,
  );
  const onlyHoldsNumbers = (local: InitializedLocal): boolean => !holdsOther(local);
  return { isTypedNumber, isNumber, onlyHoldsNumbers };
}

/** An element or the `length` of an array. */
export function isMemberRead(node: ts.Expression): node is ts.ElementAccessExpression | ts.PropertyAccessExpression {
  return ts.isElementAccessExpression(node) || (ts.isPropertyAccessExpression(node) && node.name.text === "length");
}
