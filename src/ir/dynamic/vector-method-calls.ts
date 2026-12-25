// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#8537) The proof of one call of a method (`arrays/vector-methods.ts`) of a number vector, for the module that proves
 * the vector (`source-number-vectors.ts`): the method gets what it takes, `undefined` does not pass for a number in it,
 * and a callback can take the place of its calls.
 */
import type { TypeOracle } from "../../checker/oracle.js";
import { forEachChild, ts } from "../../ts-api.js";
import { isDiscardedValue } from "../analysis/i32-slots.js";
import { type VectorArgument, type VectorCallbackResult, vectorMethodCall } from "../arrays/vector-methods.js";
import { enclosingFunction, enclosingFunctionBody } from "../functions/function-declaration-values.js";
import { functionBodyAlwaysTerminates } from "../functions/function-body-shape.js";
import { everyReturn } from "../functions/function-returns.js";
import { type InPlaceCall, inPlaceCall } from "../functions/in-place-callback.js";
import { someVectorUse, type VectorGroup } from "./number-vector-elements.js";

/** What the proof of the vectors knows. */
export interface VectorProof {
  readonly oracle: TypeOracle;
  readonly groupOf: (expression: ts.Expression) => VectorGroup | undefined;
  /** (#9302) A parameter or a result holds the group's vectors, so that another group may hold them, too. */
  readonly isShared: (group: VectorGroup) => boolean;
  /** (#9302) The call may hand an array to a function that changes it. */
  readonly passesArray: (call: ts.CallExpression) => boolean;
  readonly holdsNumbers: (vector: ts.Expression) => boolean;
  readonly isGapless: (vector: ts.Expression) => boolean;
  readonly isNumber: (value: ts.Expression) => boolean;
  /** `undefined` and NaN agree for the user of what `call` answers. */
  readonly isConsumedAsNumber: (call: ts.CallExpression) => boolean;
}

export interface VectorMethodCalls {
  readonly isProvenCall: (node: ts.Node, vector: ts.Expression) => boolean;
  /** How the method of a vector takes `value`, if that is what uses it. */
  readonly argumentOf: (value: ts.Expression) => VectorArgument | undefined;
  /** A method of a vector answers a number, or `undefined` for a user that takes it for NaN. */
  readonly isNumberCall: (node: ts.CallExpression) => boolean;
  /** `name` is a parameter of a callback put in place: each holds a number. */
  readonly isNumberParameter: (name: ts.Identifier) => boolean;
  /** What the method makes of `value`, if that is what a callback put in place answers. */
  readonly answeredTo: (value: ts.Expression) => VectorCallbackResult | undefined;
  readonly isDiscarded: (value: ts.Expression) => boolean;
}

export function vectorMethodCalls(proof: VectorProof): VectorMethodCalls {
  const { oracle, groupOf, isShared, passesArray, holdsNumbers, isGapless, isNumber, isConsumedAsNumber } = proof;
  /** The call of a vector's method that `fn` takes the place of. */
  const placeOf = (fn: ts.Node | undefined): InPlaceCall | undefined => {
    const place = fn && inPlaceCall(fn);
    return place && holdsNumbers(place.receiver) ? place : undefined;
  };
  const answeredTo = (value: ts.Expression): VectorCallbackResult | undefined =>
    placeOf(answeringFunction(value))?.shape.returns;
  const isDiscarded = (value: ts.Expression): boolean => isDiscardedValue(value) || answeredTo(value) === "nothing";

  const changes = (group: VectorGroup, body: ts.Node): boolean =>
    someVectorUse(groupOf, group, body, { store: () => true, call: ({ method }) => method.effect !== "reads" });
  /** (#9302) Two parameters may hold one vector, and a function called there may change it. */
  const mayChangeShared = (body: ts.Node): boolean => {
    const isChange = (node: ts.Node): boolean => {
      if (ts.isCallExpression(node) && passesArray(node)) return true;
      const group = ts.isExpression(node) ? groupOf(node) : undefined;
      return (group && isShared(group) && changes(group, body)) || forEachChild(node, isChange) === true;
    };
    return isChange(body);
  };
  /**
   * A read of a function's `let`, `const` or class whose declaration `call` comes before throws, which only a closure's
   * read does.
   */
  const readsLaterDeclaration =
    (call: ts.Node) =>
    (node: ts.Node): boolean => {
      const declaration = ts.isIdentifier(node) ? oracle.valueDeclarationOf(node) : undefined;
      return (
        (declaration !== undefined &&
          declaration.pos >= call.end &&
          !isReadableBefore(declaration) &&
          enclosingFunctionBody(declaration) !== undefined) ||
        forEachChild(node, readsLaterDeclaration(call)) === true
      );
    };
  const answersNumber = (body: ts.ConciseBody): boolean =>
    ts.isBlock(body)
      ? functionBodyAlwaysTerminates(body) && everyReturn(body, (value) => value !== undefined && isNumber(value))
      : isNumber(body);
  const isProvenCallback = (argument: ts.Expression, group: VectorGroup): boolean => {
    const place = inPlaceCall(argument);
    return (
      place !== undefined &&
      !changes(group, place.callback.body) &&
      !(isShared(group) && mayChangeShared(place.callback.body)) &&
      !readsLaterDeclaration(place.call)(place.callback.body) &&
      (place.shape.returns !== "number" || answersNumber(place.callback.body))
    );
  };

  return {
    isProvenCall: (node, vector) => {
      const called = vectorMethodCall(node);
      if (called?.receiver !== vector || ts.isOptionalChain(node)) return false;
      const { call, method } = called;
      const group = groupOf(vector)!;
      return (
        call.arguments.length >= method.required &&
        call.arguments.length <= method.arguments.length &&
        call.arguments.every((argument, index) =>
          typeof method.arguments[index] === "object"
            ? isProvenCallback(argument, group)
            : !ts.isSpreadElement(argument) && isNumber(argument),
        ) &&
        (!method.gapless || isGapless(vector)) &&
        (method.result !== "vector" || holdsNumbers(call)) &&
        (method.result !== "nothing" || isDiscarded(call)) &&
        // The loops that prove an index below the length know the vector by one name.
        (method.effect !== "shrinks" || (group.aliases.length === 1 && !isShared(group)))
      );
    },
    argumentOf: (value) => {
      const called = vectorMethodCall(value.parent);
      return called && holdsNumbers(called.receiver)
        ? called.method.arguments[called.call.arguments.indexOf(value)]
        : undefined;
    },
    isNumberCall: (node) => {
      const called = vectorMethodCall(node);
      if (!called || !holdsNumbers(called.receiver)) return false;
      const { result } = called.method;
      return result === "element" ? isDiscarded(node) || isConsumedAsNumber(node) : result === "number";
    },
    isNumberParameter: (name) => placeOf(parameterOwner(oracle, name)) !== undefined,
    answeredTo,
    isDiscarded,
  };
}

/** The function `value` is what one call of it answers. */
export function answeringFunction(value: ts.Expression): ts.Declaration | undefined {
  const user = value.parent;
  if (ts.isReturnStatement(user)) return enclosingFunction(user);
  return ts.isArrowFunction(user) && user.body === value ? user : undefined;
}

/** The function `name` is a parameter of. */
export function parameterOwner(oracle: TypeOracle, name: ts.Identifier): ts.Node | undefined {
  const declaration = oracle.valueDeclarationOf(name);
  return declaration && ts.isParameter(declaration) ? declaration.parent : undefined;
}

/** A `var` or a function: its name holds a value before its declaration. */
function isReadableBefore(declaration: ts.Declaration): boolean {
  if (ts.isFunctionDeclaration(declaration)) return true;
  return !ts.isClassDeclaration(declaration) && (ts.getCombinedNodeFlags(declaration) & ts.NodeFlags.BlockScoped) === 0;
}
