// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Which indexes of a proven number vector (`source-number-vectors.ts`) name an element, and which surely find
 * one. The caller proves that only element stores and the methods of `arrays/vector-methods.ts` change the array, and
 * that no function captures it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { staticIntegerRange } from "../analysis/static-numeric-range.js";
import type { EmptyArrayInferenceResult } from "../arrays/array-element-inference.js";
import { type LocalArray, leastLengthBefore, surePushes } from "../arrays/array-length-proof.js";
import { type VectorMethodCall, vectorMethodCall } from "../arrays/vector-methods.js";
import { countedLoopProvesElementRead } from "../control-flow/fixed-literal-loop-proof.js";

/** The literals and names that may hold one array, as the inference groups them: by the text of a name. */
export type VectorGroup = EmptyArrayInferenceResult;

export interface VectorGroups {
  readonly oracle: TypeOracle;
  readonly groupOf: (expression: ts.Expression) => VectorGroup | undefined;
  /** The body of the function every use of the group is in. A parameter of it may hold the group, too. */
  readonly bodyOf: (group: VectorGroup) => ts.Node;
  /** (#9302) The groups of other functions that hold the same vectors. None of them takes elements away. */
  readonly sharedWith: (group: VectorGroup) => readonly VectorGroup[];
  readonly solved: FixpointQuestions;
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
}

export interface VectorElements {
  /** (#8382) The access reads or stores an element the vector surely has by then. */
  readonly hasElement: (element: ts.ElementAccessExpression) => boolean;
  /** The index names an element, not a property, and one close enough that filling the gap before it is cheap. */
  readonly namesElement: (element: ts.ElementAccessExpression) => boolean;
  /** The read finds an element, and what was stored there is a number itself, not the `undefined` of a missing one. */
  readonly findsElement: (element: ts.ElementAccessExpression) => boolean;
  /** (#8537) Every element below the length was stored, and with a number itself. */
  readonly isGapless: (vector: ts.Expression) => boolean;
  /** (#8666) For how many elements the vector should have room when `literal` allocates it. */
  readonly roomOf: (literal: ts.ArrayLiteralExpression, completesNormally: (code: ts.Node) => boolean) => number;
}

/**
 * For how many elements the program has not stored yet a vector may take memory: at most 8 MB, about 2 ms. A store past
 * the end fills the gap before it, which the realm's hash table would not, and (#8666) nested loops may push more than
 * an int32 counts.
 */
const MAX_ELEMENTS_AHEAD = 2 ** 20;

export function vectorElements({
  oracle,
  groupOf,
  bodyOf,
  sharedWith,
  solved,
  mayBeMissing,
}: VectorGroups): VectorElements {
  const shrinking = new Map<VectorGroup, boolean>();

  /** An upper bound of an index that is an integer and not negative. */
  const greatestIndex = (element: ts.ElementAccessExpression): number => {
    const range = staticIntegerRange({ oracle }, element.argumentExpression);
    return range !== undefined && range.min >= 0 ? range.max : Infinity;
  };
  /**
   * The declaration that allocates the vector: each name of one is initialized by the literal or by a name declared
   * before it. A name that only shares the text of one (a `catch` binding, a `for-of` head) has none.
   */
  const allocationOf = (vector: ts.Expression): ts.VariableDeclaration | undefined => {
    let name = sameVector(vector);
    let end = Infinity;
    for (;;) {
      const declaration = oracle.variableDeclarationOf(name);
      if (declaration?.initializer === undefined || declaration.pos >= end) return undefined;
      const value = sameVector(declaration.initializer);
      if (!ts.isIdentifier(value)) return declaration;
      name = value;
      end = declaration.pos;
    }
  };
  const arrayOf = (vector: ts.Expression): LocalArray | undefined => {
    const group = groupOf(vector);
    const allocation = allocationOf(vector);
    if (allocation === undefined) return undefined;
    // Two blocks may each declare the name for an array of their own: the inference groups by the name's text.
    const isReceiver = (expression: ts.Expression): boolean =>
      groupOf(expression) === group && allocationOf(expression) === allocation;
    return { allocation, isReceiver };
  };
  const isBelowLength = (element: ts.ElementAccessExpression, distance: number): boolean => {
    if (countedLoopProvesElementRead(element)) return true;
    const array = arrayOf(element.expression);
    if (array === undefined) return false;
    const leastLength = shrinks(groupOf(element.expression)!) ? 0 : leastLengthBefore({ oracle }, array, element);
    return greatestIndex(element) + distance <= leastLength;
  };
  /** (#8537) A method takes elements away, so that what was pushed says nothing about the length. */
  const shrinks = (group: VectorGroup): boolean => {
    if (!shrinking.has(group))
      shrinking.set(
        group,
        someVectorUse(groupOf, (used) => used === group, bodyOf(group), {
          call: ({ method }) => method.effect === "shrinks",
        }),
      );
    return shrinking.get(group)!;
  };

  const hasElement = (element: ts.ElementAccessExpression): boolean => isBelowLength(element, 1);

  /**
   * A store goes past the end, something puts what may be a missing element of an array into the vector, or (#8537) a
   * method makes the vector out of one with a gap.
   */
  const opensGap = solved((group: VectorGroup): boolean => sharedWith(group).some(opensGap) || opensGapItself(group));
  const opensGapItself = (group: VectorGroup): boolean =>
    someVectorUse(groupOf, (used) => used === group, bodyOf(group), {
      store: (element) => !isBelowLength(element, 0) || storedInto(element).some(mayBeMissing),
      literal: ({ elements }) => elements.some(mayBeMissing),
      call: ({ call, receiver, method }) =>
        call.arguments.some((argument, index) => method.arguments[index] === "stored" && mayBeMissing(argument)) ||
        (method.result === "vector" && groupOf(call) === group && !isGapless(receiver)),
    });
  const isGapless = (vector: ts.Expression): boolean => {
    const group = groupOf(vector);
    return group !== undefined && !opensGap(group);
  };

  const roomOf: VectorElements["roomOf"] = (literal, completesNormally) => {
    const named = outermostParenthesized(literal).parent;
    if (!ts.isVariableDeclaration(named)) return 0;
    const array = arrayOf(named.name as ts.Identifier)!;
    return Math.min(surePushes({ oracle }, array, completesNormally), MAX_ELEMENTS_AHEAD);
  };

  return {
    hasElement,
    namesElement: (element) => countedLoopProvesElementRead(element) || greatestIndex(element) <= MAX_ELEMENTS_AHEAD,
    findsElement: (element) => isGapless(element.expression) && hasElement(element),
    isGapless,
    roomOf,
  };
}

/** (#8537) Whether code in `root` stores into vectors of the groups `isOf` accepts, allocates one or calls a method on one, as asked. */
export function someVectorUse(
  groupOf: VectorGroups["groupOf"],
  isOf: (group: VectorGroup) => boolean,
  root: ts.Node,
  asked: {
    readonly store?: (element: ts.ElementAccessExpression) => boolean;
    readonly literal?: (literal: ts.ArrayLiteralExpression) => boolean;
    /** Also for a call that makes a vector of such a group out of another one. */
    readonly call: (call: VectorMethodCall) => boolean;
  },
): boolean {
  const isUsed = (vector: ts.Expression): boolean => {
    const group = groupOf(vector);
    return group !== undefined && isOf(group);
  };
  const isAsked = (node: ts.Node): boolean => {
    if (ts.isElementAccessExpression(node)) {
      if (asked.store && isUsed(node.expression) && isStoreTarget(node) && asked.store(node)) return true;
    } else if (ts.isArrayLiteralExpression(node)) {
      if (asked.literal && isUsed(node) && asked.literal(node)) return true;
    } else {
      const called = vectorMethodCall(node);
      const ofGroup = called && [called.receiver, called.call].some(isUsed);
      if (ofGroup && asked.call(called)) return true;
    }
    return forEachChild(node, isAsked) === true;
  };
  return isAsked(root);
}

/** The vector itself: a method that answers its receiver (`a.reverse()`) names no other. */
function sameVector(vector: ts.Expression): ts.Expression {
  const node = skipOuterExpressions(vector);
  const called = vectorMethodCall(node);
  return called?.method.result === "receiver" ? sameVector(called.receiver) : node;
}

/** What a plain assignment puts into `target`. An update or a compound assignment stores a number it computed. */
function storedInto(target: ts.Expression): readonly ts.Expression[] {
  const user = target.parent;
  return ts.isBinaryExpression(user) && user.operatorToken.kind === ts.SyntaxKind.EqualsToken ? [user.right] : [];
}
