// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9302) Where an ordinary array goes from one function to another: into a parameter, and out as a result. As for the
 * typed arrays (`functions/typed-array-flow.ts`), every call of the function is in sight, so that the parameter or the
 * result is a number vector if everything that reaches it is one (`source-number-vectors.ts`).
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { outermostParenthesized, skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { type CallsInSight, calledFunction, type NamedFunction, passedArguments } from "../functions/calls-in-sight.js";
import { syntacticAnnotation } from "../functions/effective-type-annotations.js";
import { returnedExpressions } from "../functions/function-body-shape.js";
import { enclosingFunction } from "../functions/function-declaration-values.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";

/** A parameter, or a function for its result. */
export type VectorPlace = ts.ParameterDeclaration | NamedFunction;

export interface VectorPlaces {
  /** What the place gets, if each of it may be an array. */
  readonly arraysInto: (place: VectorPlace) => readonly ts.Expression[] | undefined;
  /** The expressions that read the place first: the name of the parameter, or the calls of the function. */
  readonly arraysOutOf: (place: VectorPlace) => readonly ts.Expression[];
  /** The function whose result the call is. */
  readonly calledBy: (call: ts.CallExpression) => NamedFunction | undefined;
  /** The place the value goes to. */
  readonly placeOf: (value: ts.Expression) => VectorPlace | undefined;
}

export function vectorPlaces(oracle: TypeOracle, calls: () => CallsInSight): VectorPlaces {
  const known = new Map<VectorPlace, readonly ts.Expression[] | undefined>();
  const calledBy = (call: ts.CallExpression): NamedFunction | undefined =>
    calledFunction(call, calls(), (name) => oracle.aliasedValueDeclarationOf(name));
  const valuesInto = (place: VectorPlace): readonly ts.Expression[] | undefined => {
    if (syntacticAnnotation(place)) return undefined;
    if (!ts.isParameter(place)) return calls().has(place) ? returnedExpressions(place) : undefined;
    return ts.isIdentifier(place.name) && !parameterIsWritten(place) ? passedArguments(place, calls()) : undefined;
  };
  const arraysInto = (place: VectorPlace): readonly ts.Expression[] | undefined => {
    if (!known.has(place)) {
      const values = valuesInto(place);
      known.set(place, values?.every(mayBeArray) ? values : undefined);
    }
    return known.get(place);
  };
  return {
    arraysInto,
    arraysOutOf: (place) => (ts.isParameter(place) ? [place.name as ts.Identifier] : calls().get(place)!),
    calledBy,
    placeOf: (value) => {
      const passed = outermostParenthesized(value);
      const { parent } = passed;
      if (ts.isCallExpression(parent)) return calledBy(parent)?.parameters[parent.arguments.indexOf(passed)];
      const fn = ts.isReturnStatement(parent) ? enclosingFunction(parent) : undefined;
      return fn && calls().has(fn as ts.Declaration) ? (fn as NamedFunction) : undefined;
    },
  };
}

function mayBeArray(value: ts.Expression): boolean {
  const node = skipOuterExpressions(value);
  return ts.isIdentifier(node) || ts.isArrayLiteralExpression(node) || ts.isCallExpression(node);
}
