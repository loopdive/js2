// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#9045) The functions of a program with sealed constructors whose every call the analysis knows, with what reaches
 * them over all of these calls, and the calls that run one of them for certain: a method that every receiver finds on
 * its prototypes, where it was before the first instance and stays.
 */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { isNullish, join, type Known } from "../analysis/object-flow/known.js";
import type { FieldType, SealedLayouts } from "../analysis/object-flow/sealed-layouts.js";
import type { SealedAccess, SealedConstructor } from "./sealed-facts.js";

export type SealedFunction = ts.FunctionExpression & { readonly body: ts.Block };

/** What a function gets and gives, over all its calls. */
export interface SealedCallable {
  readonly fn: SealedFunction;
  /** Its `this`, where its code reads it: an object in every call. */
  readonly self: FieldType | undefined;
  readonly parameters: readonly FieldType[];
  /** Undefined where the function gives no value. */
  readonly result: FieldType | undefined;
}

/** The function that the instances of some of the receivers run. */
export interface SealedTarget {
  readonly receivers: readonly SealedConstructor[];
  readonly callable: SealedCallable;
}

export interface SealedCall {
  /** At least one. Each receiver is in one of them, or finds undefined or null under the key. */
  readonly targets: readonly SealedTarget[];
  /** Whether there are receivers without the method, on which the call throws. */
  readonly mayLackMethod: boolean;
  /** The access of the method on its receiver. */
  readonly access: ts.PropertyAccessExpression | ts.ElementAccessExpression;
  readonly mayBeNullish: boolean;
}

export function sealedCalls(
  calls: readonly ts.CallExpression[],
  known: KnownTypes,
  layouts: Pick<SealedLayouts, "typeOfValue">,
  accesses: ReadonlyMap<ts.Node, SealedAccess>,
  methodOf: (maker: SealedConstructor, key: string) => ts.Node | "none" | undefined,
  receivesObject: (fn: ts.Node) => boolean,
): ReadonlyMap<ts.CallExpression, SealedCall> {
  const callables = new Map<ts.Node, SealedCallable | undefined>();
  const callableOf = (fn: ts.Node): SealedCallable | undefined => {
    if (!callables.has(fn)) callables.set(fn, isTypable(fn) ? describe(fn) : undefined);
    return callables.get(fn);
  };
  const describe = (fn: SealedFunction): SealedCallable | undefined => {
    const readsThis = contains(fn.body, (node) => node.kind === api.SyntaxKind.ThisKeyword);
    if (readsThis && !receivesObject(fn)) return undefined;
    const { contexts, functions } = known.flow;
    const self = (): Known => join(...contexts.each(fn, () => functions.activation(fn).self));
    const result = known.declared(fn);
    const isNothing = !result.open && result.types.size === 1 && result.types.has("undefined");
    return {
      fn,
      self: readsThis ? layouts.typeOfValue(self()) : undefined,
      parameters: fn.parameters.map((parameter) => layouts.typeOfValue(known.declared(parameter))),
      result: isNothing ? undefined : layouts.typeOfValue(result),
    };
  };
  /** What a call runs whose every receiver keeps its method, or nothing where one is not known. */
  const targetsOf = ({
    key,
    receivers,
    hasOtherReceivers,
  }: SealedAccess): Pick<SealedCall, "targets" | "mayLackMethod"> | undefined => {
    if (hasOtherReceivers || !receivers.every(({ keptKeys }) => keptKeys.has(key))) return undefined;
    const byFunction = new Map<ts.Node | "none" | undefined, SealedConstructor[]>();
    for (const maker of receivers) {
      const fn = methodOf(maker, key);
      byFunction.set(fn, [...(byFunction.get(fn) ?? []), maker]);
    }
    const mayLackMethod = byFunction.delete("none");
    const targets = [...byFunction].flatMap(([fn, makers]) => {
      const callable = fn && fn !== "none" && callableOf(fn);
      return callable ? [{ receivers: makers, callable }] : [];
    });
    return targets.length > 0 && targets.length === byFunction.size ? { targets, mayLackMethod } : undefined;
  };
  const found = new Map<ts.CallExpression, SealedCall>();
  for (const call of calls) {
    const { expression } = call;
    if (!api.isPropertyAccessExpression(expression) && !api.isElementAccessExpression(expression)) continue;
    if (call.questionDotToken || expression.questionDotToken || call.arguments.some(api.isSpreadElement)) continue;
    const access = accesses.get(expression);
    const run = access && targetsOf(access);
    if (run) found.set(call, { ...run, access: expression, mayBeNullish: access.mayBeNullish });
  }
  return found;
}

/**
 * Whether the function's body can be one of its own: it takes its parameters as they come, closes over nothing but the
 * top level's names, and does not look at how it was called.
 */
function isTypable(fn: ts.Node): fn is SealedFunction {
  return (
    api.isFunctionExpression(fn) &&
    !fn.name &&
    !fn.asteriskToken &&
    !fn.modifiers?.length &&
    fn.parameters.every(
      ({ name, initializer, dotDotDotToken }) => api.isIdentifier(name) && !initializer && !dotDotDotToken,
    ) &&
    isAtTopLevel(fn) &&
    !contains(fn.body, looksAtItsCall)
  );
}

function isAtTopLevel(fn: ts.Node): boolean {
  for (let at = fn.parent; !api.isSourceFile(at); at = at.parent)
    if (api.isFunctionLike(at) || api.isClassLike(at) || api.isBlock(at) || api.isIterationStatement(at, false))
      return false;
  return true;
}

const looksAtItsCall = (node: ts.Node): boolean =>
  api.isMetaProperty(node) || (api.isIdentifier(node) && (node.text === "arguments" || node.text === "eval"));

/** Whether the code itself or an arrow function in it, which shares its `this`, holds such a node. */
function contains(code: ts.Node, isSuch: (node: ts.Node) => boolean): boolean {
  if (isSuch(code)) return true;
  const isApart = api.isFunctionLike(code) && !api.isArrowFunction(code);
  return !isApart && api.forEachChild(code, (child) => contains(child, isSuch)) === true;
}
