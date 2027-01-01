// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a `new` makes, where it always runs one constructor, or (#10835) one of the two that its callee `a ? A : B` names. */
import type { ts } from "../../ts-api.js";
import { skipOuterExpressions } from "../../shared/binding-writes.js";
import { ts as api } from "../../ts-api.js";
import type { KnownTypes } from "../analysis/object-flow/known-types.js";
import { type Known, objectsOf } from "../analysis/object-flow/known.js";
import type { AbstractObject } from "../analysis/object-flow/objects.js";
import { steadyObject } from "../analysis/object-flow/steady.js";
import { hasGenericCall, isOnly } from "./sealed-constructors.js";

/** The two expressions that `new (a ? A : B)(…)` chooses from. */
export function chosenCallees(node: ts.NewExpression): readonly [ts.Expression, ts.Expression] | undefined {
  const callee = skipOuterExpressions(node.expression);
  return api.isConditionalExpression(callee) ? [callee.whenTrue, callee.whenFalse] : undefined;
}

/** Every expression that gives a constructor to `node`. */
export const calleesOf = (node: ts.NewExpression): readonly ts.Expression[] => chosenCallees(node) ?? [node.expression];

/** The `new` that `callee` is one of the callees of. */
export const constructionOf = (callee: ts.Expression): ts.NewExpression =>
  api.findAncestor(callee.parent, api.isNewExpression)!;

/** Whether the callee is one known function, never undefined or null, and no argument is spread. */
export const runsDirectly = (callee: ts.Expression, known: KnownTypes): boolean =>
  !constructionOf(callee).arguments?.some(api.isSpreadElement) && known.expression(callee).types.size === 1;

/** The function that makes the instance; the object of a literal has none. */
export const makerOf = (object: AbstractObject, { flow }: KnownTypes): AbstractObject | undefined =>
  flow.madeWith(object, "function");

/**
 * What the `new` makes with `callee`, where it is always an instance of the one function that it calls. (#9150) A class
 * runs in no other way than a direct call: its function object throws where `new` does not call it itself.
 */
export function instanceMadeWith(callee: ts.Expression, known: KnownTypes): AbstractObject | undefined {
  const node = constructionOf(callee);
  const made = known.expression(node);
  if (callee !== node.expression) return chosenInstance(callee, made, known);
  const [instance] = objectsOf(made);
  if (!isOnly(made, instance) || !isOnly(known.expression(callee), makerOf(instance!, known))) return undefined;
  return hasGenericCall(instance!) || runsDirectly(callee, known) ? instance : undefined;
}

/** The choice is made before the arguments run, and what it chose is read after them: so that has to stay the same. */
function chosenInstance(callee: ts.Expression, made: Known, known: KnownTypes): AbstractObject | undefined {
  const maker = steadyObject(callee, known);
  if (!maker || made.open || !runsDirectly(callee, known)) return undefined;
  const [instance, ...others] = objectsOf(made).filter((object) => makerOf(object, known) === maker);
  return instance && others.length === 0 && !hasGenericCall(instance) ? instance : undefined;
}
