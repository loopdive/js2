// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** What a program names of objects, for the choice between the lean modules of js2 and those of Node. */
import { ts } from "../../ts-api.js";

export const words = (text: string): ReadonlySet<string> => new Set(text.split(/\s+/));

export const isText = (node: ts.Node | undefined): node is ts.StringLiteralLike =>
  node !== undefined && ts.isStringLiteralLike(node);

/** The member that `node` names of an object, also as `object["name"]`. */
export function memberOf(node: ts.Node): string | undefined {
  if (ts.isPropertyAccessExpression(node)) return node.name.text;
  return ts.isElementAccessExpression(node) && isText(node.argumentExpression)
    ? node.argumentExpression.text
    : undefined;
}
