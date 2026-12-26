// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9704) The object flow gives a parameter the types of the calls that run. A call in a branch or a function that never
 * runs is lowered all the same, and a value with another type of its own does not fit the parameter there. A dynamic
 * value does: the call converts it.
 */
import type { ProvenDeclaration, ProvenType } from "../../shared/proven-types.js";
import { forEachChild, ts } from "../../ts-api.js";
import { everyYieldedValue } from "../analysis/carrier-expression.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type CallsInSight, declarationRead, passedArguments } from "./calls-in-sight.js";

const FLAGS = { number: ts.TypeFlags.NumberLike, string: ts.TypeFlags.StringLike } as const;

const isTyped = (held: ts.Type, type: keyof typeof FLAGS): boolean =>
  held.isUnion() ? held.types.every((each) => isTyped(each, type)) : (held.flags & FLAGS[type]) !== 0;

/** Those of `byFlow` that every argument of a call that never runs fits. `proven` are all declarations with a type. */
export function fittingCallsThatNeverRun(
  byFlow: readonly ProvenDeclaration[],
  proven: readonly ProvenDeclaration[],
  types: KnownTypes,
  calls: CallsInSight,
  checker: ts.TypeChecker,
): readonly ProvenDeclaration[] {
  const typed: ReadonlySet<ts.Node> = new Set(proven.map(({ declaration }) => declaration));
  const asked = new Set<ts.Node>();
  /** Something that `node` reads has a type of its own, or gets one from the proof or from what its callers pass. */
  const mayBeTyped = (node: ts.Node): boolean => {
    if (!ts.isIdentifier(node)) return forEachChild(node, mayBeTyped) === true;
    const declaration = declarationRead(checker, node);
    if (!declaration || asked.has(declaration)) return false;
    if (typed.has(declaration)) return true;
    asked.add(declaration);
    if (ts.isParameter(declaration)) return passedArguments(declaration, calls)?.some(isOrMayBeTyped) === true;
    if (!ts.isVariableDeclaration(declaration)) return false;
    return !declaration.initializer || isOrMayBeTyped(declaration.initializer);
  };
  const isOrMayBeTyped = (value: ts.Expression): boolean => !isDynamic(value) || mayBeTyped(value);
  const isDynamic = (value: ts.Expression): boolean =>
    (checker.getTypeAtLocation(value).flags & ts.TypeFlags.Any) !== 0;
  const fits = (value: ts.Expression, type: ProvenType): boolean => {
    asked.clear();
    return isDynamic(value)
      ? !mayBeTyped(value)
      : typeof type === "string" && isTyped(checker.getTypeAtLocation(value), type);
  };
  const runs = (argument: ts.Expression): boolean => types.expression(argument).types.size > 0;
  return byFlow.filter(
    ({ declaration, type }) =>
      !ts.isParameter(declaration) ||
      passedArguments(declaration, calls)!.every(
        (argument) => runs(argument) || everyYieldedValue(argument, (value) => fits(value, type)),
      ),
  );
}
