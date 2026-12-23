// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) The empty array literals the Prepared lane lays out as a vector of unboxed numbers instead of a realm array.
 *
 * A realm array is a hash table, because any code may define a getter on an index, freeze it or read it as an object.
 * A literal whose every use is visible in its function, never leaves it and only stores numbers can observe none of
 * that. (#8537) Neither can the array a method makes of such a vector (`arrays/vector-methods.ts`).
 * `EmptyArrayElementInference` closes the aliases and the escapes; this module adds what the native dynamic lane needs
 * before a source node may be typed by it:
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
import { isStoreTarget, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isCondition } from "../analysis/i32-slots.js";
import {
  isEqualityOperator,
  isNumberCompoundAssignOperator,
  isNumericReaderOperator,
} from "../analysis/operand-admissibility.js";
import {
  type EmptyArrayElementInference,
  inferEmptyArrayElementTypes,
  type ProvenVectorUses,
} from "../arrays/array-element-inference.js";
import { vectorMethodCall } from "../arrays/vector-methods.js";
import { isAssignmentOperatorKind } from "../bindings/assignment-statement-shape.js";
import { enclosingFunction, enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { inPlaceCall } from "../functions/in-place-callback.js";
import { arrayPrototypesArePristine } from "../realm/pristine-prototypes.js";
import { completesNormally } from "./normal-completion.js";
import { type VectorGroup, vectorElements } from "./number-vector-elements.js";
import {
  type InitializedLocal,
  isMemberRead,
  isNumberFact,
  type NumberSources,
  provenNumbers,
} from "./proven-numbers.js";
import { parameterOwner, vectorMethodCalls } from "./vector-method-calls.js";

export interface SourceNumberVectors {
  /** `expression` is a number vector: what allocates it, or a name every value of which is one. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /**
   * `node` reads a number out of a number vector: an element, its `length`, what a method answers, or (#8537) a
   * parameter of a callback put in place.
   */
  readonly readsNumber: (node: ts.Expression) => boolean;
  /** The value is a number, perhaps one computed from numbers out of a number vector. */
  readonly isNumber: (value: ts.Expression) => boolean;
  /** Every value the local ever holds is such a number. */
  readonly onlyHoldsNumbers: (local: ts.VariableDeclaration) => boolean;
  /** (#8382) `access` reads or stores an element the number vector surely has by then. */
  readonly hasElement: (access: ts.ElementAccessExpression) => boolean;
  /** (#8666) For how many elements the number vector `literal` allocates should have room, if it is one. */
  readonly roomOf: (literal: ts.ArrayLiteralExpression) => number | undefined;
  /** (#8537) A method of a number vector answers a Boolean. */
  readonly readsBoolean: (node: ts.Expression) => boolean;
  /** (#8537) `fn` is a callback of a number vector's method and takes the place of its calls. */
  readonly isInPlace: (fn: ts.Node | undefined) => boolean;
}

export interface NumberVectorProgram extends Pick<NumberSources, "carries" | "otherWrites"> {
  readonly sourceFiles: readonly ts.SourceFile[];
  readonly oracle: TypeOracle;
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

const NO_NUMBER_VECTORS: SourceNumberVectors = {
  isVector: () => false,
  readsNumber: () => false,
  isNumber: () => false,
  onlyHoldsNumbers: () => false,
  hasElement: () => false,
  roomOf: () => undefined,
  readsBoolean: () => false,
  isInPlace: () => false,
};

/** Without a `program` (a lane without the dynamic carrier) there is none. */
export function sourceNumberVectors(program: NumberVectorProgram | undefined): SourceNumberVectors {
  if (program === undefined) return NO_NUMBER_VECTORS;
  const { sourceFiles, oracle, carries, otherWrites, isHoisted } = program;
  const inferences = new Map<VectorFunction, EmptyArrayElementInference>();
  const owners = new Map<VectorGroup, VectorFunction>();
  const answers = new Map<VectorGroup, boolean>();
  const proofs: Proof[] = [];

  const inferenceOf = (fn: VectorFunction): EmptyArrayElementInference => {
    let inference = inferences.get(fn);
    if (!inference) inferences.set(fn, (inference = inferEmptyArrayElementTypes(fn, oracle, undefined, PROVEN_USES)));
    return inference;
  };
  /** (#8537) The function whose code `node` is: a callback put in place is code of the function around it. */
  const homeOf = (node: ts.Node): VectorFunction | undefined => {
    const fn = enclosingFunction(node) as VectorFunction | undefined;
    const place = fn && inPlaceCall(fn);
    const group = place && groupOf(place.receiver);
    return group && answers.get(group) !== false ? owners.get(group) : fn;
  };
  const groupOf = (expression: ts.Expression): VectorGroup | undefined => {
    const node = skipOuterExpressions(expression);
    if (!ts.isIdentifier(node) && !ts.isArrayLiteralExpression(node) && !ts.isCallExpression(node)) return undefined;
    const fn = homeOf(node);
    const group = fn?.body && inferenceOf(fn).resultForExpression(node);
    if (group?.kind !== "resolved" || group.elementKind !== "number") return undefined;
    owners.set(group, fn!);
    return group;
  };
  const bodyOf = (group: VectorGroup): ts.Node => owners.get(group)!.body!;
  const { namesElement, findsElement, hasElement, isGapless, roomOf } = vectorElements({ oracle, groupOf, bodyOf });

  /** A function's own variable that no read sees before its initializer is stored. */
  const isInitializedLocal = (declaration: ts.VariableDeclaration): declaration is InitializedLocal =>
    declaration.initializer !== undefined &&
    ts.isIdentifier(declaration.name) &&
    enclosingFunctionBody(declaration) !== undefined &&
    !isHoisted(declaration);
  // The program's fact, asked by the first proof.
  let pristine: boolean | "asked" | undefined;
  const prototypesArePristine = (): boolean => {
    if (pristine === undefined) {
      pristine = "asked";
      pristine = arrayPrototypesArePristine(sourceFiles, isTypedNumber);
    }
    return pristine === true;
  };

  const isVector = (expression: ts.Expression): boolean => {
    // Whether a callback around the vector is code of this function has to be known before its own proof.
    if (proofs.length === 0) isInPlace(enclosingFunction(expression));
    const group = groupOf(expression);
    if (group === undefined) return false;
    if (!answers.has(group)) {
      // `carries` asks while the answer is open, and memoises what it makes of it. It is told "a realm array", which
      // boxes the values computed from the group: so that is the answer.
      const open = pristine === "asked" || proofs.some(({ groups }) => groups.has(group));
      if (open || !prove(() => holdsNumbers(expression))) answers.set(group, false);
    }
    return answers.get(group)!;
  };
  const isInPlace = (fn: ts.Node | undefined): boolean => {
    const place = fn && inPlaceCall(fn);
    return place !== undefined && isVector(place.receiver);
  };
  /** Whether `claim` holds with every group it assumes to hold numbers. All of them are then answered. */
  const prove = (claim: () => boolean): boolean => {
    if (!prototypesArePristine()) return false;
    const proof: Proof = { groups: new Set(), locals: new Set() };
    // The inference finds the uses in every callback that could be put in place. In one that is not, `groupOf` is
    // another function's answer.
    const failsIn =
      (group: VectorGroup) =>
      (node: ts.Node): boolean =>
        (ts.isExpression(node) &&
          inferenceOf(owners.get(group)!).resultForExpression(node) === group &&
          !(groupOf(node) === group && (isDeclaredName(node) ? isInitializedLocal(node.parent) : isProvenUse(node)))) ||
        forEachChild(node, failsIn(group)) === true;
    proofs.push(proof);
    let proven = claim();
    // Checking a group may add another; the set's iteration reaches it.
    for (const group of proof.groups) proven &&= !failsIn(group)(bodyOf(group));
    proofs.pop();
    proven &&= [...proof.groups].every((group) => answers.get(group) !== false);
    if (proven) for (const group of proof.groups) answers.set(group, true);
    return proven;
  };

  /** `prove`, asked once per node: a value in a long sum is asked about once for every operand. */
  const proveOnce = (proven: Map<ts.Node, boolean>, node: ts.Node, claim: () => boolean): boolean => {
    if (!proven.has(node)) proven.set(node, prove(claim));
    return proven.get(node)!;
  };

  const holdsNumbers = (vector: ts.Expression): boolean => {
    const group = groupOf(vector);
    if (group === undefined) return false;
    if (!answers.has(group)) proofs.at(-1)!.groups.add(group);
    return answers.get(group) ?? true;
  };
  const { isTypedNumber, isNumber, onlyHoldsNumbers } = provenNumbers({
    oracle,
    carries,
    otherWrites,
    isInitializedLocal,
    holdsNumbers,
    isNumberCall: (call) => isNumberCall(call),
    isNumberParameter: (name) => isNumberParameter(name),
    assumedLocals: () => proofs.at(-1)!.locals,
  });

  const { isProvenCall, argumentOf, isNumberCall, isNumberParameter, answeredTo, isDiscarded } = vectorMethodCalls({
    oracle,
    groupOf,
    holdsNumbers,
    isGapless,
    isNumber,
    isConsumedAsNumber: (call) => isConsumedAsNumber(call),
  });

  /** What `use`, a name of the vector or what allocates it, does with it. */
  const isProvenUse = (use: ts.Expression): boolean => {
    if (ts.isArrayLiteralExpression(use)) return use.elements.length === 0 && initializesName(use);
    const made = vectorMethodCall(use);
    if (made && !holdsNumbers(made.receiver)) return false;
    const member = use.parent;
    if (ts.isElementAccessExpression(member) && member.expression === use) return isProvenElement(member);
    if (!ts.isPropertyAccessExpression(member) || member.expression !== use)
      return initializesName(use) || (made !== undefined && isDiscarded(use));
    if (member.name.text === "length") return !isStoreTarget(member) && !ts.isDeleteExpression(member.parent);
    return isProvenCall(member.parent, use);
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
    if (ts.isVariableDeclaration(user)) return isInitializedLocal(user) && onlyHoldsNumbers(user);
    return ts.isReturnStatement(user) || answeredTo(value) === "number" || argumentOf(value) !== undefined;
  };
  /** ToNumber is all the user of the possibly missing element applies to it, or its truth: `undefined` and NaN agree. */
  const isConsumedAsNumber = (element: ts.ElementAccessExpression | ts.CallExpression): boolean => {
    let value: ts.Expression = element;
    while (ts.isParenthesizedExpression(value.parent)) value = value.parent;
    const user = value.parent;
    if (ts.isElementAccessExpression(element) && !isNumberFact(oracle.typeFactOf(element))) return false;
    if (ts.isPrefixUnaryExpression(user)) return !isUpdate(user);
    const answered = answeredTo(value);
    if (answered !== undefined) return answered !== "number";
    if (isCondition(value)) return true;
    // A value stored into a vector: that vector reads it back as a number.
    if (ts.isCallExpression(user)) return ["stored", "converted"].includes(argumentOf(value) as string);
    if (!ts.isBinaryExpression(user)) return false;
    const operator = user.operatorToken.kind;
    const other = user.left === value ? user.right : user.left;
    // The assignment's own value is still the element.
    if (operator === ts.SyntaxKind.EqualsToken)
      return (
        user.right === value &&
        isDiscarded(user) &&
        ts.isElementAccessExpression(other) &&
        holdsNumbers(other.expression)
      );
    if (isNumberCompoundAssignOperator(operator)) return user.right === value && isNumber(other);
    // Two missing elements are equal; two NaN are not.
    if (isEqualityOperator(operator) && ts.isElementAccessExpression(skipOuterExpressions(other))) return false;
    return (
      (operator === ts.SyntaxKind.PlusToken || isEqualityOperator(operator) || isNumericReaderOperator(operator)) &&
      isNumber(other)
    );
  };

  const isVectorCall = (node: ts.Node): boolean => {
    const called = vectorMethodCall(node);
    return called !== undefined && isVector(called.receiver);
  };
  const numbers = new Map<ts.Node, boolean>();
  const numberCalls = new Map<ts.Node, boolean>();
  const numberLocals = new Map<ts.Node, boolean>();
  const isNumberOnce = (value: ts.Expression): boolean => proveOnce(numbers, value, () => isNumber(value));
  const completes = (code: ts.Node): boolean => completesNormally({ oracle, isVector, isNumber: isNumberOnce }, code);
  return {
    isVector,
    readsNumber: (expression) => {
      const node = skipOuterExpressions(expression);
      if (ts.isCallExpression(node))
        return isVectorCall(node) && proveOnce(numberCalls, node, () => isNumberCall(node));
      if (ts.isIdentifier(node)) return isInPlace(parameterOwner(oracle, node));
      return isMemberRead(node) && isVector(node.expression);
    },
    isInPlace,
    readsBoolean: (node) => isVectorCall(node) && vectorMethodCall(node)!.method.result === "boolean",
    isNumber: isNumberOnce,
    onlyHoldsNumbers: (local) =>
      isInitializedLocal(local) && proveOnce(numberLocals, local, () => onlyHoldsNumbers(local)),
    hasElement: (access) => isVector(access.expression) && hasElement(access),
    roomOf: (literal) => (isVector(literal) ? roomOf(literal, completes) : undefined),
  };
}

const PROVEN_USES: ProvenVectorUses = {
  methodOf: vectorMethodCall,
  isInPlace: (fn) => inPlaceCall(fn) !== undefined,
};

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
