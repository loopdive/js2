// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#9377, #9393) `new Array(n)`: an array of `n` holes, and `new Array(n).fill(value)`, which has none. */
import { outermostParenthesized } from "./binding-writes.js";
import { ts } from "../ts-api.js";

export type SizedArray = (ts.NewExpression | ts.CallExpression) & { readonly expression: ts.Identifier };

const isOneValue = (args: readonly ts.Expression[]): boolean => args.length === 1 && !ts.isSpreadElement(args[0]!);

/**
 * `node` is `new Array(n)` or `Array(n)`. The caller asks whether `Array` is the realm's own, and whether the single
 * argument is a number: any other is an element, not a length.
 */
export function isSizedArray(node: ts.Node): node is SizedArray {
  if (!ts.isNewExpression(node) && !ts.isCallExpression(node)) return false;
  const { expression: callee, arguments: args } = node;
  return ts.isIdentifier(callee) && callee.text === "Array" && args !== undefined && isOneValue(args);
}

/** The array is that of `new Array(n).fill(value)`. */
export function isFilledAtOnce(array: SizedArray): boolean {
  const method = outermostParenthesized(array).parent;
  if (!ts.isPropertyAccessExpression(method) || method.name.text !== "fill") return false;
  const call = method.parent;
  // With a start or an end it leaves holes.
  return ts.isCallExpression(call) && call.expression === method && isOneValue(call.arguments);
}
