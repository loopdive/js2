// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) The array literals the Prepared lane lays out as a vector of unboxed numbers instead of a realm array.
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
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { suspends } from "../analysis/loop-counter.js";
import { isNumberCompoundAssignOperator } from "../analysis/operand-admissibility.js";
import type { NumberBufferResolver } from "../arrays/number-buffer-lowering.js";
import { type EmptyArrayElementInference, inferEmptyArrayElementTypes } from "../arrays/array-element-inference.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import { isAssignedByPatternOrForOfHead } from "../bindings/destructuring-pattern-shape.js";
import { enclosingFunction, enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { arrayPrototypesArePristine } from "../realm/pristine-prototypes.js";
import { isUpdate, numberConsumers } from "./number-consumers.js";
import { type VectorGroup, vectorElements } from "./number-vector-elements.js";
import { type InitializedLocal, isMemberRead, type NumberSources, provenNumbers } from "./proven-numbers.js";
import {
  comparesIntegerElements,
  isComparedWithElement,
  type NumberBufferProgram,
  sourceNumberBuffers,
} from "./source-number-buffers.js";

export interface SourceNumberVectors {
  /** `expression` is a number vector: the literal that allocates it, or a name every value of which is one. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /** The array is one, or (#8886) a number buffer. */
  readonly holdsNumbers: (array: ts.Expression) => boolean;
  /** (#8886) It is a number buffer. */
  readonly isBuffer: (array: ts.Expression) => boolean;
  /** (#8886) How a member of a number buffer is read or stored. */
  readonly bufferAccess: NonNullable<NumberBufferResolver["numberBufferAccess"]>;
  /** `node` reads a number out of such an array: an element, its `length`, or the length a `push` answers. */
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

export interface NumberVectorProgram
  extends Pick<NumberSources, "carries" | "otherWrites">, Pick<NumberBufferProgram, "isPristineGlobal"> {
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
  holdsNumbers: () => false,
  isBuffer: () => false,
  bufferAccess: () => undefined,
  readsNumber: () => false,
  mayReadNumber: () => false,
  isNumber: () => false,
  onlyHoldsNumbers: () => false,
  hasElement: () => false,
};

/** Without a `program` (a lane without the dynamic carrier) there is none. */
export function sourceNumberVectors(program: NumberVectorProgram | undefined): SourceNumberVectors {
  if (program === undefined) return NO_NUMBER_VECTORS;
  const { sourceFiles, oracle, solved, carries, otherWrites, isHoisted, isPristineGlobal } = program;
  const inferences = new Map<VectorFunction, EmptyArrayElementInference>();
  const owners = new Map<VectorGroup, VectorFunction>();

  const inferenceOf = (fn: VectorFunction): EmptyArrayElementInference => {
    let inference = inferences.get(fn);
    if (!inference) inferences.set(fn, (inference = inferEmptyArrayElementTypes(fn, oracle, undefined, () => true)));
    return inference;
  };
  const groupOf = (expression: ts.Expression): VectorGroup | undefined => {
    const node = skipOuterExpressions(expression);
    if (!ts.isIdentifier(node) && !ts.isArrayLiteralExpression(node)) return undefined;
    const fn = enclosingFunction(node);
    // The inference reads a function. A frame that keeps its locals over a `yield` or an `await` has no vector slot.
    if (!fn?.body || ts.isClassStaticBlockDeclaration(fn) || suspends(fn)) return undefined;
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
    readsNumber: (read) => readsNumber(read),
    solved,
  });
  const mayInheritElements = solved(
    (files: readonly ts.SourceFile[]) => !arrayPrototypesArePristine(files, isTypedNumber),
  );
  const buffers = sourceNumberBuffers({
    sourceFiles,
    oracle,
    solved,
    isPristineGlobal,
    isNumber,
    mayInheritElements: () => mayInheritElements(sourceFiles),
  });
  const isBuffer = (array: ts.Expression): boolean => buffers.bufferOf(array) !== undefined;
  const holdsNumbers = (array: ts.Expression): boolean => isVector(array) || isBuffer(array);
  const { isConsumedAsNumber, isLocalConsumedAsNumber } = numberConsumers({
    oracle,
    solved,
    isNumber,
    holdsNumbers,
    tellsMissingApart: (equality) => comparesIntegerElements(equality, buffers),
  });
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
    if (ts.isArrayLiteralExpression(use)) return use.elements.every(isNumber) && initializesName(use);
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
    return isReadAsNumber(element) || (isCopied(element) && findsElement(element));
  };

  /** The element, or the local it initializes, is read as a number only. */
  const isReadAsNumber = (element: ts.Expression): boolean => {
    const user = element.parent;
    if (ts.isParenthesizedExpression(user)) return isReadAsNumber(user);
    if (!ts.isVariableDeclaration(user)) return isConsumedAsNumber(element);
    return isInitializedLocal(user) && onlyHoldsNumbers(user) && isLocalConsumedAsNumber(user);
  };
  /** The value goes on as it is, to a place that holds any number. */
  const isCopied = (value: ts.Expression): boolean => {
    const user = value.parent;
    if (ts.isParenthesizedExpression(user)) return isCopied(user);
    if (ts.isConditionalExpression(user)) return isNumber(user) && isCopied(user);
    if (ts.isVariableDeclaration(user)) return isInitializedLocal(user) && onlyHoldsNumbers(user);
    return ts.isReturnStatement(user);
  };
  /** The element of a buffer may be missing, for a user that sees it is. */
  const answersUndefined = solved(
    (element: ts.ElementAccessExpression): boolean =>
      !isStoreTarget(element) && !buffers.hasElement(element) && !isReadAsNumber(element),
  );
  /** `node` reads an element, the `length` or the length a `push` answers of an array `isArray` accepts. */
  const reads =
    (isArray: (receiver: ts.Expression) => boolean) =>
    (expression: ts.Expression): boolean => {
      const node = skipOuterExpressions(expression);
      if (ts.isCallExpression(node))
        return ts.isPropertyAccessExpression(node.expression) && isArray(node.expression.expression);
      return isMemberRead(node) && isArray(node.expression);
    };
  const readsNumber = (expression: ts.Expression): boolean => {
    if (!reads(holdsNumbers)(expression)) return false;
    const node = skipOuterExpressions(expression);
    return !ts.isElementAccessExpression(node) || isVector(node.expression) || !answersUndefined(node);
  };
  return {
    isVector,
    holdsNumbers,
    isBuffer,
    bufferAccess: (access) => {
      const buffer = buffers.bufferOf(access.expression);
      if (!buffer) return undefined;
      if (!ts.isElementAccessExpression(access)) return { buffer, missing: "NaN" };
      if (answersUndefined(access)) return { buffer, missing: "undefined" };
      return { buffer, missing: isComparedWithElement(access, buffers) ? "marker" : "NaN" };
    },
    readsNumber,
    mayReadNumber: reads((receiver) => groupOf(receiver) !== undefined || buffers.mayBeBuffer(receiver)),
    isNumber,
    onlyHoldsNumbers: (local) => isInitializedLocal(local) && onlyHoldsNumbers(local),
    hasElement: (access) => (isVector(access.expression) ? hasElement(access) : buffers.hasElement(access)),
  };
}

/** The name a declaration binds: it does not use the value. */
function isDeclaredName(node: ts.Expression): node is ts.Expression & { readonly parent: ts.VariableDeclaration } {
  return ts.isVariableDeclaration(node.parent) && node.parent.name === node;
}
