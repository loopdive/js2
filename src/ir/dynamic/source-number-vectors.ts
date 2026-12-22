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
 * Fail-closed: a use this module does not model keeps the realm array.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { type IdentifierWrite, isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isDiscardedValue } from "../analysis/i32-slots.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import { type EmptyArrayElementInference, inferEmptyArrayElementTypes } from "../arrays/array-element-inference.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import { arrayPrototypesArePristine } from "../realm/pristine-prototypes.js";
import { type VectorGroup, vectorElements } from "./number-vector-elements.js";

export interface SourceNumberVectors {
  /** `expression` is a number vector: the literal that allocates it, or a name every value of which is one. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /** `node` reads a number out of a number vector: an element or its `length`. */
  readonly readsNumber: (node: ts.Expression) => boolean;
  /** (#8382) `access` reads or stores an element the number vector surely has by then. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
}

export interface NumberVectorProgram {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
  /** The value may be the dynamic value (`source-dynamic-provenance.ts`). */
  readonly carries: (expression: ts.Expression) => boolean;
  /**
   * The stores into a local other than its declaration's, or `undefined` when they are unknown or one always stores the
   * dynamic value.
   */
  readonly otherWrites: (name: ts.Identifier) => readonly IdentifierWrite[] | undefined;
  /** A `var` that may be read before its declaration stores into it. */
  readonly isHoisted: (declaration: ts.VariableDeclaration) => boolean;
}

type VectorFunction = Parameters<typeof inferEmptyArrayElementTypes>[0];

/**
 * The groups proven together, each because one before it reads its elements as numbers (`a[i] * b[j]`), and the locals
 * between them. All are assumed to hold numbers while every store into them is checked, so one failure fails the first.
 */
interface Proof {
  readonly groups: Set<VectorGroup>;
  readonly locals: Set<ts.VariableDeclaration>;
}

/** Without a `program` (a lane without the dynamic carrier) there is none. */
export function sourceNumberVectors(program: NumberVectorProgram | undefined): SourceNumberVectors {
  if (program === undefined) return { isVector: () => false, readsNumber: () => false, hasElement: () => false };
  const { sourceFiles, oracle, carries, otherWrites, isHoisted } = program;
  const inferences = new Map<VectorFunction, EmptyArrayElementInference>();
  const owners = new Map<VectorGroup, VectorFunction>();
  const answers = new Map<VectorGroup, boolean>();
  const proofs: Proof[] = [];

  const inferenceOf = (fn: VectorFunction): EmptyArrayElementInference => {
    let inference = inferences.get(fn);
    if (!inference) inferences.set(fn, (inference = inferEmptyArrayElementTypes(fn, oracle)));
    return inference;
  };
  const groupOf = (expression: ts.Expression): VectorGroup | undefined => {
    const node = skipOuterExpressions(expression);
    if (!ts.isIdentifier(node) && !ts.isArrayLiteralExpression(node)) return undefined;
    const fn = enclosingFunction(node);
    const group = fn && inferenceOf(fn).resultForExpression(node);
    if (group?.kind !== "resolved" || group.elementKind !== "number") return undefined;
    owners.set(group, fn!);
    return group;
  };
  const bodyOf = (group: VectorGroup): ts.Node => owners.get(group)!.body!;
  const { namesElement, findsElement, hasElement } = vectorElements({ oracle, groupOf, bodyOf });

  /** A function's own variable that no read sees before its initializer is stored. */
  const isInitializedLocal = (declaration: ts.VariableDeclaration): declaration is InitializedLocal =>
    declaration.initializer !== undefined &&
    ts.isIdentifier(declaration.name) &&
    enclosingFunction(declaration) !== undefined &&
    !isHoisted(declaration);
  const isTypedNumber = (value: ts.Expression): boolean =>
    oracle.typeFactOf(value).kind === "number" && !carries(value);
  // The program's fact, asked by the first group.
  let pristine: boolean | "asked" | undefined;
  const prototypesArePristine = (): boolean => {
    if (pristine === undefined) {
      pristine = "asked";
      pristine = arrayPrototypesArePristine(sourceFiles, isTypedNumber);
    }
    return pristine === true;
  };

  const isVector = (expression: ts.Expression): boolean => {
    const group = groupOf(expression);
    if (group === undefined) return false;
    if (!answers.has(group)) {
      // `carries` asks while the answer is open, and memoises what it makes of it. It is told "a realm array", which
      // boxes the values computed from the group: so that is the answer.
      const open = pristine === "asked" || proofs.some(({ groups }) => groups.has(group));
      if (open || !prototypesArePristine() || !prove(group)) answers.set(group, false);
    }
    return answers.get(group)!;
  };
  /** Answers every group of the proof when it holds. */
  const prove = (first: VectorGroup): boolean => {
    const proof: Proof = { groups: new Set([first]), locals: new Set() };
    const failsIn =
      (group: VectorGroup) =>
      (node: ts.Node): boolean =>
        (ts.isExpression(node) &&
          groupOf(node) === group &&
          !(isDeclaredName(node) ? isInitializedLocal(node.parent) : isProvenUse(node))) ||
        forEachChild(node, failsIn(group)) === true;
    proofs.push(proof);
    // Checking a group may add another; the set's iteration reaches it.
    let proven = true;
    for (const group of proof.groups) proven &&= !failsIn(group)(bodyOf(group));
    proofs.pop();
    proven &&= [...proof.groups].every((group) => answers.get(group) !== false);
    if (proven) for (const group of proof.groups) answers.set(group, true);
    return proven;
  };

  const readsElement = (vector: ts.Expression): boolean => {
    const group = groupOf(vector);
    if (group === undefined) return false;
    if (!answers.has(group)) proofs.at(-1)!.groups.add(group);
    return answers.get(group) ?? true;
  };
  const isNumber = (value: ts.Expression): boolean => {
    const node = skipOuterExpressions(value);
    if (oracle.typeFactOf(node).kind !== "number") return false;
    if (isMemberRead(node)) return readsElement(node.expression);
    if (ts.isConditionalExpression(node)) return isNumber(node.whenTrue) && isNumber(node.whenFalse);
    if (ts.isBinaryExpression(node) && ADDITIONS.has(node.operatorToken.kind))
      return isNumber(node.left) && isNumber(node.right);
    const local = ts.isIdentifier(node) ? oracle.variableDeclarationOf(node) : undefined;
    return local && isInitializedLocal(local) ? holdsNumber(local) : isTypedNumber(node);
  };
  /** Every value the local ever holds is a number. */
  const holdsNumber = (local: InitializedLocal): boolean => {
    const { locals } = proofs.at(-1)!;
    if (locals.has(local)) return true;
    locals.add(local);
    const stores = otherWrites(local.name);
    return (
      isNumber(local.initializer) &&
      stores !== undefined &&
      stores.every((store) => store.kind === "numeric" || (store.kind === "value" && isNumber(store.expr)))
    );
  };

  /** What `use`, a name of the vector or its literal, does with it. */
  const isProvenUse = (use: ts.Expression): boolean => {
    if (ts.isArrayLiteralExpression(use)) return use.elements.length === 0 && initializesName(use);
    const member = use.parent;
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
    if (!isNumber(element.argumentExpression)) return false;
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
    if (ts.isVariableDeclaration(user)) return isInitializedLocal(user) && holdsNumber(user);
    return ts.isReturnStatement(user);
  };
  /** ToNumber is all the user of the element read applies to it, or its truth: `undefined` and NaN agree. */
  const isConsumedAsNumber = (element: ts.ElementAccessExpression): boolean => {
    let value: ts.Expression = element;
    while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
    const user = value.parent;
    if (oracle.typeFactOf(element).kind !== "number") return false;
    if (ts.isPrefixUnaryExpression(user)) return !isUpdate(user);
    if (ts.isIfStatement(user) || ts.isWhileStatement(user)) return true;
    if (ts.isConditionalExpression(user)) return user.condition === value;
    // A value stored into a vector: that vector reads it back as a number.
    if (ts.isCallExpression(user))
      return ts.isPropertyAccessExpression(user.expression) && readsElement(user.expression.expression);
    if (!ts.isBinaryExpression(user)) return false;
    const operator = user.operatorToken.kind;
    const other = user.left === value ? user.right : user.left;
    // The assignment's own value is still the element.
    if (operator === ts.SyntaxKind.EqualsToken)
      return (
        user.right === value &&
        isDiscardedValue(user) &&
        ts.isElementAccessExpression(other) &&
        readsElement(other.expression)
      );
    if (isNumberCompoundAssignOperator(operator)) return user.right === value && isNumber(other);
    // Two missing elements are equal; two NaN are not.
    if (isEqualityOperator(operator) && ts.isElementAccessExpression(skipOuterExpressions(other))) return false;
    return (
      (operator === ts.SyntaxKind.PlusToken || isEqualityOperator(operator) || isNumericReaderOperator(operator)) &&
      isNumber(other)
    );
  };

  return {
    isVector,
    readsNumber: (expression) => {
      const node = skipOuterExpressions(expression);
      return isMemberRead(node) && isVector(node.expression);
    },
    hasElement: (access) => isVector(access.expression) && hasElement(access),
  };
}

const ADDITIONS: ReadonlySet<ts.SyntaxKind> = new Set([ts.SyntaxKind.PlusToken, ts.SyntaxKind.PlusEqualsToken]);

type InitializedLocal = ts.VariableDeclaration & { readonly name: ts.Identifier; readonly initializer: ts.Expression };

function enclosingFunction(node: ts.Node): VectorFunction | undefined {
  const owner = ts.findAncestor(node.parent, ts.isFunctionLike);
  return owner && "body" in owner && owner.body ? (owner as VectorFunction) : undefined;
}

/** The name a declaration binds: it does not use the value. */
function isDeclaredName(node: ts.Expression): node is ts.Expression & { readonly parent: ts.VariableDeclaration } {
  return ts.isVariableDeclaration(node.parent) && node.parent.name === node;
}

/** An element or the `length` of an array. */
function isMemberRead(node: ts.Expression): node is ts.ElementAccessExpression | ts.PropertyAccessExpression {
  return ts.isElementAccessExpression(node) || (ts.isPropertyAccessExpression(node) && node.name.text === "length");
}

function isUpdate(node: ts.Node): boolean {
  return (
    ts.isPostfixUnaryExpression(node) ||
    (ts.isPrefixUnaryExpression(node) &&
      (node.operator === ts.SyntaxKind.PlusPlusToken || node.operator === ts.SyntaxKind.MinusMinusToken))
  );
}
