// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8369) Which indexes of a proven number vector (`source-number-vectors.ts`) name an element, and which surely find
 * one. The caller proves that only element stores and the methods of `arrays/vector-methods.ts` change the array, and
 * that no function captures it.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { isStoreTarget, outermostParenthesized } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { FixpointQuestions } from "../analysis/least-fixpoint.js";
import { type LocalArray, surePushes } from "../arrays/array-length-proof.js";
import { sameVector } from "../arrays/vector-methods.js";
import { someVectorUse, type StoredValue, storedValues, type VectorGroup } from "./vector-uses.js";
import { elementRanges } from "./element-ranges.js";
import { type SizedVectors, sizedVectors } from "./sized-vectors.js";
import { vectorIndexProof, type VectorIndexProgram, type VectorOrigin } from "./vector-index-proof.js";

export interface VectorGroups extends Omit<VectorIndexProgram, "allocationOf" | "isShared" | "elementRange"> {
  readonly oracle: TypeOracle;
  readonly groupOf: (expression: ts.Expression) => VectorGroup | undefined;
  /** The body of the function every use of the group is in. A parameter of it may hold the group, too. */
  readonly bodyOf: (group: VectorGroup) => ts.Node;
  /** (#9302) The groups of other functions that hold the same vectors. None of them takes elements away. */
  readonly sharedWith: (group: VectorGroup) => readonly VectorGroup[];
  readonly solved: FixpointQuestions;
  /** The array is one: every use of it is proven. */
  readonly isVector: (expression: ts.Expression) => boolean;
  /** The number may stand for a missing element. */
  readonly mayBeMissing: (value: ts.Expression) => boolean;
}

export interface VectorElements extends Pick<SizedVectors, "isWorthItsMemory"> {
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

export function vectorElements(program: VectorGroups): VectorElements {
  const { oracle, groupOf, bodyOf, sharedWith, solved, mayBeMissing } = program;

  /**
   * The declaration that the vector comes from: each name of one is initialized by the literal, by a call or by a name
   * declared before it, or it is (#9302) a parameter. A name that only shares the text of one (a `catch` binding, a
   * `for-of` head) has none, and so has an array of anything else, which code out of sight may resize.
   */
  const allocationOf = (vector: ts.Expression): VectorOrigin | undefined => {
    if (!groupOf(vector)) return undefined;
    let name = sameVector(vector);
    let end = Infinity;
    for (;;) {
      const declaration = oracle.variableDeclarationOf(name);
      const parameter = declaration ? undefined : oracle.valueDeclarationOf(name);
      if (parameter && ts.isParameter(parameter)) return parameter;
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
    if (allocation === undefined || !ts.isVariableDeclaration(allocation)) return undefined;
    // Two blocks may each declare the name for an array of their own: the inference groups by the name's text.
    const isReceiver = (expression: ts.Expression): boolean =>
      groupOf(expression) === group && allocationOf(expression) === allocation;
    return { allocation, isReceiver };
  };
  const isShared = (vector: ts.Expression): boolean => sharedWith(groupOf(vector)!).length > 0;
  const stored = new Map<VectorGroup, readonly StoredValue[]>();
  const storedIn = (group: VectorGroup): readonly StoredValue[] => {
    if (!stored.has(group)) stored.set(group, storedValues(groupOf, group, bodyOf(group)));
    return stored.get(group)!;
  };
  const elementRange = elementRanges({
    ...program,
    groupsAround: (group) => {
      const groups = new Set([group]);
      for (const each of groups) for (const other of sharedWith(each)) groups.add(other);
      return groups;
    },
    storedValues: storedIn,
    takesFromOthers: (group) => makesVector(group, () => true),
    isNatural: (value, vector) => indexes.isNatural(value, vector),
    isGapless: (vector) => isGapless(vector),
    hasElement: (element) => hasElement(element),
  });
  const indexes = vectorIndexProof({ ...program, allocationOf, isShared, elementRange });
  const { isWithin, isUpTo, isShortAfter } = indexes;
  const { isWorthItsMemory, startsWithoutHole } = sizedVectors({
    ...program,
    isShortAfter,
    mostAhead: MAX_ELEMENTS_AHEAD,
  });

  const hasElement = (element: ts.ElementAccessExpression): boolean => isWithin(element, -1);

  /**
   * A store goes past the end, something puts what may be a missing element of an array into the vector, or (#8537) a
   * method makes the vector out of one with a gap, or (#9393) it starts with holes.
   */
  const opensGap = solved((group: VectorGroup): boolean => sharedWith(group).some(opensGap) || opensGapItself(group));
  const opensGapItself = (group: VectorGroup): boolean =>
    storedIn(group).some(({ value }) => value && mayBeMissing(value)) ||
    someVectorUse(groupOf, (used) => used === group, bodyOf(group), {
      store: (element) => !isWithin(element, 0),
      sized: (array) => !startsWithoutHole(array),
      call: () => false,
    }) ||
    makesVector(group, (receiver) => !isGapless(receiver));
  /** A method makes a vector of the group out of one that `isOf` accepts. */
  const makesVector = (group: VectorGroup, isOf: (receiver: ts.Expression) => boolean): boolean =>
    someVectorUse(groupOf, (used) => used === group, bodyOf(group), {
      call: ({ call, receiver, method }) => method.result === "vector" && groupOf(call) === group && isOf(receiver),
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
    isWorthItsMemory,
    hasElement,
    namesElement: (element) => isWithin(element, 0) || isUpTo(element, MAX_ELEMENTS_AHEAD),
    findsElement: (element) => isGapless(element.expression) && hasElement(element),
    isGapless,
    roomOf,
  };
}
