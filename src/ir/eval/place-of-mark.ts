// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
import { ts } from "../../ts-api.js";

/**
 * The end of `function`, `function*` or `class`, for the mark of what the function `node` answers as its text
 * (`textMark`); undefined where that has no such place.
 */
export function placeOfMark(node: ts.Node): number | undefined {
  if (!ts.isFunctionDeclaration(node) && !ts.isFunctionExpression(node) && !ts.isClassLike(node)) return undefined;
  const head = /^(?:(?:async )?function\*?|class)/.exec(node.getText());
  return head ? node.getStart() + head[0].length : undefined;
}
