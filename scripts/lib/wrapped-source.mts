// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { isStoreTarget } from "../../src/shared/binding-writes.ts";
import { ts } from "../../src/ts-api.ts";

/** Whether the link of the chain is one with `?.`: `a?.b` in `a?.b.c`. */
const startsChain = (link: ts.OptionalChain): boolean =>
  "questionDotToken" in link && link.questionDotToken !== undefined;

/** Whether a call around the expression keeps what it means: `o.m()` would lose `this`, and `x = 1` its target. */
export function canWrap(node: ts.Expression): boolean {
  const { parent } = node;
  // Only a name can be wrapped where it is called, but not where it means a direct `eval`.
  const isCalledName =
    ts.isCallExpression(parent) && !parent.questionDotToken && ts.isIdentifier(node) && node.text !== "eval";
  const isCallee =
    (ts.isCallExpression(parent) || ts.isNewExpression(parent)) && parent.expression === node && !isCalledName;
  const isInChain = ts.isOptionalChain(parent) && parent.expression === node && !startsChain(parent);
  const isTemplate = ts.isTaggedTemplateExpression(parent);
  const isName =
    ts.isShorthandPropertyAssignment(parent) ||
    ts.isHeritageClause(parent) ||
    ts.isClassLike(parent) ||
    (ts.isFunctionLike(parent) && parent.name === node);
  const isPlace = ts.isDeleteExpression(parent) || ts.isTypeOfExpression(parent) || isStoreTarget(node);
  const isDirective = ts.isStringLiteral(node) && ts.isExpressionStatement(parent);
  const isNoValue =
    node.kind === ts.SyntaxKind.SuperKeyword ||
    ts.isSpreadElement(node) ||
    ts.isOmittedExpression(node) ||
    ts.isPrivateIdentifier(node);
  return !(isCallee || isInChain || isTemplate || isName || isPlace || isDirective || isNoValue);
}

export interface Wrap {
  readonly node: ts.Node;
  readonly before: string;
  readonly after: string;
}

/** `source` with text around some of its nodes. Of two wraps of one node, the later stands inside. */
export function wrappedSource(source: string, wraps: readonly Wrap[]): string {
  const marks = wraps.flatMap(({ node, before, after }, index) => [
    { at: node.getStart(), length: node.getWidth(), index, text: before },
    { at: node.end, length: -node.getWidth(), index: -index, text: after },
  ]);
  // Where one ends, the next begins; and the longer one is outside.
  marks.sort(
    (a, b) => a.at - b.at || Math.sign(a.length) - Math.sign(b.length) || b.length - a.length || a.index - b.index,
  );
  let [out, from] = ["", 0];
  for (const { at, text } of marks) {
    out += source.slice(from, at) + text;
    from = at;
  }
  return out + source.slice(from);
}
