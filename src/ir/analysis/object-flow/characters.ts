// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/**
 * (#10985) Which calls cut at most one code unit out of a text: `text.charAt(at)`, and `text.substring(at, at + 1)`, where
 * both spellings of `at` give the same number. `slice` and `substr` do so too.
 */
import { skipOuterExpressions } from "../../../shared/binding-writes.js";
import { i32LiteralValue } from "../i32-slots.js";
import { ts as api } from "../../../ts-api.js";
import type { ts } from "../../../ts-api.js";
import { isWhole, type Known, onlyHolds } from "./known.js";
import { pathOf } from "./store-where-missing.js";

/** Whether `end` is spelled as the number that follows `start`. */
function isNext(end: ts.Expression, start: ts.Expression): boolean {
  const [from, to] = [i32LiteralValue(start), i32LiteralValue(end)];
  if (from !== null) return to === from + 1;
  const sum = skipOuterExpressions(end);
  if (!api.isBinaryExpression(sum) || sum.operatorToken.kind !== api.SyntaxKind.PlusToken) return false;
  const path = pathOf(skipOuterExpressions(start), "this");
  return (
    path !== undefined && i32LiteralValue(sum.right) === 1 && pathOf(skipOuterExpressions(sum.left), "this") === path
  );
}

/** The place of the unit that `call`, one of `method`, cuts out, by what it spells; undefined where it can cut out more. */
export function placeOfUnit(call: ts.CallExpression, method: string): ts.Expression | undefined {
  if (call.arguments.some(api.isSpreadElement)) return undefined;
  const callee = skipOuterExpressions(call.expression);
  if (!api.isPropertyAccessExpression(callee) || callee.name.text !== method) return undefined;
  const [start, end, ...others] = call.arguments;
  if (!start || others.length > 0) return undefined;
  if (method === "charAt" || !end) return method === "charAt" && !end ? start : undefined;
  const isOne = method === "substr" ? i32LiteralValue(end) === 1 : isNext(end, start);
  return isOne ? start : undefined;
}

/** What the flow knows of a place. */
interface Places {
  valueAt(node: ts.Expression): Known;
  runsGetter(value: Known, name: string, at: ts.Node): boolean;
}

/**
 * Whether every evaluation of `place`, a name or a path of names, gives the same number until the next store, one without
 * a fraction: what lies just below 2 gives 3 with 1 added.
 */
export function isSteadyPlace(place: ts.Expression, flow: Places): boolean {
  const node = skipOuterExpressions(place);
  if (!onlyHolds(flow.valueAt(node), isWhole)) return false;
  for (
    let part: ts.Expression = node;
    api.isPropertyAccessExpression(part);
    part = skipOuterExpressions(part.expression)
  )
    if (flow.runsGetter(flow.valueAt(part.expression), part.name.text, part)) return false;
  return true;
}
