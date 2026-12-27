// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9091, #9302) How a value goes from one function to another where every call is in sight (`calls-in-sight.ts`): into
 * a parameter, and out as the result.
 */
import { outermostParenthesized } from "../../shared/binding-writes.js";
import { ts } from "../../ts-api.js";
import { parameterIsWritten } from "../numeric/lattice-param-facts.js";
import { type CallsInSight, calledFunction, type NamedFunction, passedArguments } from "./calls-in-sight.js";
import { returnedExpressions } from "./function-body-shape.js";

/** A parameter, or a function for its result. */
export type FunctionPlace = ts.ParameterDeclaration | NamedFunction;

export const isFunctionPlace = (node: ts.Node): node is FunctionPlace =>
  ts.isParameter(node) || (ts.isFunctionDeclaration(node) && node.name !== undefined && node.body !== undefined);

export interface FunctionPlaces {
  /** The function whose result the call is. */
  readonly calleeOf: (call: ts.CallExpression) => NamedFunction | undefined;
  /** The place the value goes to. */
  readonly placeOf: (value: ts.Expression) => FunctionPlace | undefined;
  /** Every value the place ever holds, if the sources show them all. */
  readonly storedInto: (place: FunctionPlace) => readonly ts.Expression[] | undefined;
}

export function functionPlaces(
  inSight: () => CallsInSight,
  declarationOf: (name: ts.Identifier) => ts.Declaration | undefined,
): FunctionPlaces {
  const calleeOf = (call: ts.CallExpression): NamedFunction | undefined =>
    calledFunction(call, inSight(), declarationOf);
  return {
    calleeOf,
    placeOf: (value) => {
      const passed = outermostParenthesized(value);
      const user = passed.parent;
      if (ts.isCallExpression(user)) return calleeOf(user)?.parameters[user.arguments.indexOf(passed)];
      const fn = ts.isReturnStatement(user) ? ts.findAncestor(user, ts.isFunctionLike) : undefined;
      return fn && inSight().has(fn) ? (fn as NamedFunction) : undefined;
    },
    storedInto: (place) => {
      if (ts.isParameter(place))
        return !ts.isIdentifier(place.name) || parameterIsWritten(place)
          ? undefined
          : passedArguments(place, inSight());
      const isCalledDirectly = inSight()
        .get(place)
        ?.every((call) => !call.arguments.some(ts.isSpreadElement));
      return isCalledDirectly ? returnedExpressions(place) : undefined;
    },
  };
}
