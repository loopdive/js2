// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9377) `new Array(n).fill(value)`: an array of `n` elements that are all there. */
import { outermostParenthesized } from "./binding-writes.js";
import { ts } from "../ts-api.js";

export type SizedArray = (ts.NewExpression | ts.CallExpression) & { readonly expression: ts.Identifier };

const isOneValue = (args: readonly ts.Expression[]): boolean => args.length === 1 && !ts.isSpreadElement(args[0]!);

/**
 * `node` is the `new Array(n)` or `Array(n)` of `new Array(n).fill(value)`. Until the `fill` the array has holes. The
 * caller asks whether `Array` is the realm's own. A single argument that is no number is an element, not a length.
 */
export function isFilledArray(node: ts.Node): node is SizedArray {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return false;
  const { expression: callee, arguments: args } = node;
  if (!ts.isIdentifier(callee) || callee.text !== "Array" || !args || !isOneValue(args)) return false;
  const method = outermostParenthesized(node).parent;
  if (!ts.isPropertyAccessExpression(method) || method.name.text !== "fill") return false;
  const call = method.parent;
  // With a start or an end it leaves holes.
  return ts.isCallExpression(call) && call.expression === method && isOneValue(call.arguments);
}
