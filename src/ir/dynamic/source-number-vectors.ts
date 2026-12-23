// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) The empty array literals the Prepared lane lays out as a vector of unboxed numbers instead of a realm array.
 *
 * A realm array is a hash table, because any code may define a getter on an index, freeze it or read it as an object.
 * A literal whose every use is visible in its function, never leaves it and only stores numbers can observe none of
 * that. `EmptyArrayElementInference` closes the aliases and the escapes; this module adds what the native dynamic lane
 * needs before a source node may be typed by it:
 *
 * - every stored value is a number, for the checker (from-ast types by it) and here: it does not carry the dynamic
 *   value;
 * - every index is a number, and every stored one names an element, close enough that filling the gap before it costs
 *   little: another key (`a[-1]`, `a["length"]`) names a property, which a vector does not have;
 * - every element read finds an element (`number-vector-elements.ts`), or is consumed as a number. A missing element is
 *   `undefined`, which the vector reads as NaN: the same value once ToNumber is applied to it, a different one to
 *   `=== undefined`, `typeof` or a copy;
 * - a missing element inherits nothing (`arrayPrototypesArePristine`).
 *
 * An array may take its numbers from another one (`a.push(b[0] * 2)`), a local or a function result between them, and
 * the other way round. So each question here asks for what is no number, and is answered in one fixpoint with what
 * carries the dynamic value: such a cycle holds numbers unless something else enters it.
 *
 * Fail-closed: a use this module does not model keeps the realm array.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isCondition, isDiscardedValue } from "../analysis/i32-slots.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { type EmptyArrayElementInference, inferEmptyArrayElementTypes } from "../arrays/array-element-inference.js";
import { isSyncGeneratorFunction } from "../async/generator-selection.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { enclosingFunction, enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { arrayPrototypesArePristine } from "../realm/pristine-prototypes.js";
import { type VectorGroup, vectorElements } from "./number-vector-elements.js";
import { type InitializedLocal, isMemberRead, type NumberSources, provenNumbers } from "./proven-numbers.js";

export interface SourceNumberVectors {
  /** `expression` is a number vector: the literal that allocates it, or a name every value of which is one. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /** `node` reads a number out of a number vector: an element, its `length`, or the length a `push` answers. */
  readonly readsNumber: (node: ts.Expression) => boolean;
  /** The same out of an array that is a number vector if it is proven to be one. */
  readonly mayReadNumber: (node: ts.Expression) => boolean;
  /** The value is a number, perhaps one computed from numbers out of a number vector. */
  readonly isNumber: (value: ts.Expression) => boolean;
  /** Every value the local ever holds is such a number. */
  readonly onlyHoldsNumbers: (local: ts.VariableDeclaration) => boolean;
  /** (#8382) `access` reads or stores an element the number vector surely has by then. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
}

export interface NumberVectorProgram extends Pick<NumberSources, "carries" | "otherWrites"> {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  /** The fixpoint `carries` is answered by. */
  readonly solved: FixpointQuestions;
  /** A `var` that may be read before its declaration stores into it. */
  readonly isHoisted: (declaration: ts.VariableDeclaration) => boolean;
}

type VectorFunction = Parameters<typeof inferEmptyArrayElementTypes>[0];

const NO_NUMBER_VECTORS: SourceNumberVectors = {
  isVector: () => false,
  readsNumber: () => false,
  mayReadNumber: () => false,
  isNumber: () => false,
  onlyHoldsNumbers: () => false,
  hasElement: () => false,
};

/** Without a `program` (a lane without the dynamic carrier) there is none. */
export function sourceNumberVectors(program: NumberVectorProgram | undefined): SourceNumberVectors {
  if (program === undefined) return NO_NUMBER_VECTORS;
  const { sourceFiles, oracle, solved, carries, otherWrites, isHoisted } = program;
  const inferences = new Map<VectorFunction, EmptyArrayElementInference>();
  const owners = new Map<VectorGroup, VectorFunction>();

  const inferenceOf = (fn: VectorFunction): EmptyArrayElementInference => {
    let inference = inferences.get(fn);
    if (!inference) inferences.set(fn, (inference = inferEmptyArrayElementTypes(fn, oracle)));
    return inference;
  };
  const groupOf = (expression: ts.Expression): VectorGroup | undefined => {
    const node = skipOuterExpressions(expression);
    if (!ts.isIdentifier(node) && !ts.isArrayLiteralExpression(node)) return undefined;
    const fn = enclosingFunction(node) as VectorFunction | undefined;
    // A generator's frame, which keeps its locals over a `yield`, has no slot for a vector.
    if (!fn?.body || isSyncGeneratorFunction(fn)) return undefined;
    const group = inferenceOf(fn).resultForExpression(node);
    if (group?.kind !== "resolved" || group.elementKind !== "number") return undefined;
    owners.set(group, fn);
    return group;
  };
  const bodyOf = (group: VectorGroup): ts.Node => owners.get(group)!.body!;
  const { namesElement, findsElement, hasElement } = vectorElements({ oracle, groupOf, bodyOf });

  /** A function's own variable that no read sees before its initializer is stored. */
  const isInitializedLocal = (declaration: ts.VariableDeclaration): declaration is InitializedLocal =>
    declaration.initializer !== undefined &&
    ts.isIdentifier(declaration.name) &&
    enclosingFunctionBody(declaration) !== undefined &&
    !isHoisted(declaration);
  const isVector = (expression: ts.Expression): boolean => {
    const group = groupOf(expression);
    return group !== undefined && !holdsOther(group);
  };
  const { isTypedNumber, isNumber, onlyHoldsNumbers } = provenNumbers({
    oracle,
    carries,
    otherWrites,
    isInitializedLocal,
    holdsNumbers: isVector,
    solved,
  });
  const mayInheritElements = solved(
    (files: readonly ts.SourceFile[]) => !arrayPrototypesArePristine(files, isTypedNumber),
  );
  const holdsOther = solved((group: VectorGroup): boolean => {
    const failsIn = (node: ts.Node): boolean =>
      (ts.isExpression(node) &&
        groupOf(node) === group &&
        !(isDeclaredName(node) ? isInitializedLocal(node.parent) : isProvenUse(node))) ||
      forEachChild(node, failsIn) === true;
    return mayInheritElements(sourceFiles) || failsIn(bodyOf(group));
  });

  /** What `use`, a name of the vector or its literal, does with it. */
  const isProvenUse = (use: ts.Expression): boolean => {
    if (ts.isArrayLiteralExpression(use)) return use.elements.length === 0 && initializesName(use);
    const member = use.parent;
    // `a?.[0]`, and `a.push?.(1)`: from-ast lowers a chain over dynamic values.
    if (ts.isOptionalChain(member) || ts.isOptionalChain(member.parent)) return false;
    if (ts.isElementAccessExpression(member) && member.expression === use) return isProvenElement(member);
    if (!ts.isPropertyAccessExpression(member) || member.expression !== use) return initializesName(use);
    if (member.name.text === "length") return !isStoreTarget(member) && !ts.isDeleteExpression(member.parent);
    const call = member.parent;
    return (
      member.name.text === "push" &&
      ts.isCallExpression(call) &&
      call.expression === member &&
      call.arguments.length === 1 &&
      !ts.isSpreadElement(call.arguments[0]!) &&
      isNumber(call.arguments[0]!)
    );
  };
  /** The value goes to one name, which only ever holds this value (a slot has no vector type before emission). */
  const initializesName = (value: ts.Expression): boolean => {
    const user = value.parent;
    if (ts.isParenthesizedExpression(user)) return initializesName(user);
    return ts.isVariableDeclaration(user) && isInitializedLocal(user) && otherWrites(user.name)?.length === 0;
  };
  const isProvenElement = (element: ts.ElementAccessExpression): boolean => {
    // `[a[0] = 5] = v`: the `=` gives the target a default, and the pattern stores what it reads.
    if (isAssignedByPatternOrForOfHead(element) || !isNumber(element.argumentExpression)) return false;
    const user = element.parent;
    if (ts.isBinaryExpression(user) && user.left === element && isAssignmentOperatorKind(user.operatorToken.kind))
      return (
        namesElement(element) &&
        (user.operatorToken.kind === ts.SyntaxKind.EqualsToken ||
          isNumberCompoundAssignOperator(user.operatorToken.kind)) &&
        isNumber(user.right)
      );
    if (isUpdate(user)) return namesElement(element);
    return isConsumedAsNumber(element) || (isCopied(element) && findsElement(element));
  };

  /** The value goes on as it is, to a place that holds any number. */
  const isCopied = (value: ts.Expression): boolean => {
    const user = value.parent;
    if (ts.isParenthesizedExpression(user)) return isCopied(user);
    if (ts.isConditionalExpression(user)) return isNumber(user) && isCopied(user);
    if (ts.isVariableDeclaration(user)) return isInitializedLocal(user) && onlyHoldsNumbers(user);
    return ts.isReturnStatement(user);
  };
  /** ToNumber is all the user of the element read applies to it, or its truth: `undefined` and NaN agree. */
  const isConsumedAsNumber = (element: ts.ElementAccessExpression): boolean => {
    let value: ts.Expression = element;
    while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
    const user = value.parent;
    if (oracle.typeFactOf(element).kind !== "number") return false;
    if (ts.isPrefixUnaryExpression(user)) return !isUpdate(user);
    if (isCondition(value)) return true;
    // A value stored into a vector: that vector reads it back as a number.
    if (ts.isCallExpression(user))
      return ts.isPropertyAccessExpression(user.expression) && isVector(user.expression.expression);
    if (!ts.isBinaryExpression(user)) return false;
    const operator = user.operatorToken.kind;
    const other = user.left === value ? user.right : user.left;
    // The assignment's own value is still the element.
    if (operator === ts.SyntaxKind.EqualsToken)
      return (
        user.right === value &&
        isDiscardedValue(user) &&
        ts.isElementAccessExpression(other) &&
        isVector(other.expression)
      );
    if (isNumberCompoundAssignOperator(operator)) return user.right === value && isNumber(other);
    // Two missing elements are equal; two NaN are not.
    if (isEqualityOperator(operator) && ts.isElementAccessExpression(skipOuterExpressions(other))) return false;
    return (
      (operator === ts.SyntaxKind.PlusToken || isEqualityOperator(operator) || isNumericReaderOperator(operator)) &&
      isNumber(other)
    );
  };

  /** `node` reads an element, the `length` or the length a `push` answers of an array `isArray` accepts. */
  const reads =
    (isArray: (receiver: ts.Expression) => boolean) =>
    (expression: ts.Expression): boolean => {
      const node = skipOuterExpressions(expression);
      if (ts.isCallExpression(node))
        return ts.isPropertyAccessExpression(node.expression) && isArray(node.expression.expression);
      return isMemberRead(node) && isArray(node.expression);
    };
  // Settled per node: a value in a long sum is asked about once for every operand.
  const isNoNumber = solved((value: ts.Expression): boolean => !isNumber(value));
  return {
    isVector,
    readsNumber: reads(isVector),
    mayReadNumber: reads((receiver) => groupOf(receiver) !== undefined),
    isNumber: (value) => !isNoNumber(value),
    onlyHoldsNumbers: (local) => isInitializedLocal(local) && onlyHoldsNumbers(local),
    hasElement: (access) => isVector(access.expression) && hasElement(access),
  };
}

/** The name a declaration binds: it does not use the value. */
function isDeclaredName(node: ts.Expression): node is ts.Expression & { readonly parent: ts.VariableDeclaration } {
  return ts.isVariableDeclaration(node.parent) && node.parent.name === node;
}

function isUpdate(node: ts.Node): boolean {
  return (
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
  );
}
