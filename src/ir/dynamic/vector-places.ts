// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9302) Where an ordinary array goes from one function to another. The parameter or the result is a number vector if
 * everything that reaches it is one (`source-number-vectors.ts`), and the vectors on both sides are the same.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { forEachChild, ts } from "../../ts-api.js";
import type { CallsInSight } from "../functions/calls-in-sight.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { type FunctionPlace, type FunctionPlaces, functionPlaces } from "../functions/function-places.js";
import type { VectorGroup } from "./number-vector-elements.js";

export interface VectorPlaces extends Pick<FunctionPlaces, "calleeOf" | "placeOf"> {
  /** What the place gets, if it gets anything (a function may always throw) and each of it may be an array. */
  readonly arraysInto: (place: FunctionPlace) => readonly ts.Expression[] | undefined;
  /** The expressions that read the place first: the name of the parameter, or the calls of the function. */
  readonly arraysOutOf: (place: FunctionPlace) => readonly ts.Expression[];
  readonly mayHoldArrays: (place: FunctionPlace | undefined) => boolean;
}

export function vectorPlaces(oracle: TypeOracle, calls: () => CallsInSight): VectorPlaces {
  const { calleeOf, placeOf, storedInto } = functionPlaces(calls, (name) => oracle.aliasedValueDeclarationOf(name));
  const known = new Map<FunctionPlace, readonly ts.Expression[] | undefined>();
  const arraysInto = (place: FunctionPlace): readonly ts.Expression[] | undefined => {
    if (!known.has(place)) {
      const values = syntacticAnnotation(place) || isReadByParameters(place) ? undefined : storedInto(place);
      known.set(place, values?.length && values.every(mayBeArray) ? values : undefined);
    }
    return known.get(place);
  };
  return {
    calleeOf,
    placeOf,
    arraysInto,
    arraysOutOf: (place) => (ts.isParameter(place) ? [place.name as ts.Identifier] : calls().get(place)!),
    mayHoldArrays: (place) => place !== undefined && arraysInto(place) !== undefined,
  };
}

function mayBeArray(value: ts.Expression): boolean {
  const node = skipOuterExpressions(value);
  return ts.isIdentifier(node) || ts.isArrayLiteralExpression(node) || ts.isCallExpression(node);
}

/** `f(a, n = a.pop())`: the proofs about a vector read the body of the function, not the defaults before it. */
function isReadByParameters(place: FunctionPlace): boolean {
  if (!ts.isParameter(place)) return false;
  const { text } = place.name as ts.Identifier;
  const isRead = (node: ts.Node): boolean =>
    (ts.isIdentifier(node) && node.text === text) || forEachChild(node, isRead) === true;
  return place.parent.parameters.some((other) => other !== place && isRead(other));
}

export interface SharedVectors {
  /** The parameters whose vectors the group holds. */
  readonly parametersOf: (group: VectorGroup) => readonly ts.ParameterDeclaration[];
  /** The groups of other functions that a parameter, a result or an argument shares its vectors with. */
  readonly sharedWith: (group: VectorGroup) => readonly VectorGroup[];
}

export function sharedVectors(
  { arraysInto, arraysOutOf, calleeOf, placeOf }: VectorPlaces,
  groupOf: (expression: ts.Expression) => VectorGroup | undefined,
  ownerOf: (group: VectorGroup) => ts.SignatureDeclaration & { readonly body?: ts.Node },
): SharedVectors {
  const shared = new Map<VectorGroup, readonly VectorGroup[]>();
  const parametersOf = (group: VectorGroup): readonly ts.ParameterDeclaration[] =>
    ownerOf(group).parameters.filter(({ name }) => ts.isIdentifier(name) && groupOf(name) === group);
  const groupsAround = (group: VectorGroup): readonly VectorGroup[] => {
    const vectors: ts.Expression[] = parametersOf(group).flatMap((parameter) => arraysInto(parameter) ?? []);
    const visit = (node: ts.Node): void => {
      if (ts.isExpression(node) && groupOf(node) === group) {
        const place = placeOf(node);
        if (place) vectors.push(...arraysOutOf(place));
        const callee = ts.isCallExpression(node) ? calleeOf(node) : undefined;
        if (callee) vectors.push(...(arraysInto(callee) ?? []));
      }
      forEachChild(node, visit);
    };
    visit(ownerOf(group).body!);
    return [...new Set(vectors.map(groupOf))].filter((other) => other !== undefined);
  };
  return {
    parametersOf,
    sharedWith: (group) => {
      if (!shared.has(group)) shared.set(group, groupsAround(group));
      return shared.get(group)!;
    },
  };
}
