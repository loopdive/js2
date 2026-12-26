// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { forEachChild, ts } from "../ts-api.js";

/** What stands between the parentheses of a callee and its arguments: nothing, a comment, `?.` or type arguments. */
const MAY_CALL_PARENTHESES = /\)\s*(?:\(|\/|\?\.|<)/;

/**
 * Take the parentheses off the callees of the unchecked `source`: `(ops[key])(x)` calls with `ops` as its receiver, as
 * `ops[key](x)` does, and `(f)(x)` is `f(x)` (§13.3.6.1, a parenthesized Reference stays one). The text stays, for
 * positions. An optional chain ends at its parentheses, so `(a?.b)(x)` keeps them.
 */
export function unwrapParenthesizedCallees(source: ts.SourceFile): void {
  if (MAY_CALL_PARENTHESES.test(source.text)) unwrapCallees(source);
}

function unwrapCallees(node: ts.Node): void {
  if (ts.isCallExpression(node) && ts.isParenthesizedExpression(node.expression)) {
    let callee: ts.Expression = node.expression;
    while (ts.isParenthesizedExpression(callee)) callee = callee.expression;
    if (isReference(callee)) {
      Object.assign(node, { expression: callee });
      Object.assign(callee, { parent: node });
    }
  }
  forEachChild(node, unwrapCallees);
}

const isReference = (callee: ts.Expression): boolean =>
  ts.isIdentifier(callee) ||
  ((ts.isPropertyAccessExpression(callee) || ts.isElementAccessExpression(callee)) && !ts.isOptionalChain(callee));
