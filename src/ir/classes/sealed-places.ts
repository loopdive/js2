// Copyright (c) 2026 Loopdive GmbH. Licensed under Apache-2.0 WITH LLVM-exception.
/** (#8948) The places in some code that the facts about sealed constructors speak of. */
import type { ts } from "../../ts-api.js";
import { ts as api } from "../../ts-api.js";
import { functionAround } from "./general-uses.js";

export type Access = ts.PropertyAccessExpression | ts.ElementAccessExpression;

export const isAccess = (node: ts.Node): node is Access =>
  api.isPropertyAccessExpression(node) || api.isElementAccessExpression(node);

export interface Places {
  readonly accesses: readonly Access[];
  /** (#9495) The parts of the object patterns that declare names. */
  readonly parts: readonly ts.BindingElement[];
  readonly constructions: readonly ts.NewExpression[];
  readonly literals: readonly ts.ObjectLiteralExpression[];
  readonly calls: readonly ts.CallExpression[];
  /** The operands of `+`. */
  readonly addends: readonly ts.Expression[];
  /** The functions that read `new.target`: the constructor's body runs as a call. */
  readonly newTargets: ReadonlySet<ts.Node>;
}

export function placesIn(code: ts.Node): Places {
  const accesses: Access[] = [];
  const parts: ts.BindingElement[] = [];
  const constructions: ts.NewExpression[] = [];
  const literals: ts.ObjectLiteralExpression[] = [];
  const calls: ts.CallExpression[] = [];
  const addends: ts.Expression[] = [];
  const newTargets = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (isAccess(node)) accesses.push(node);
    else if (api.isObjectBindingPattern(node)) parts.push(...node.elements);
    else if (api.isNewExpression(node)) constructions.push(node);
    else if (api.isObjectLiteralExpression(node)) literals.push(node);
    else if (api.isCallExpression(node)) calls.push(node);
    else if (api.isBinaryExpression(node) && node.operatorToken.kind === api.SyntaxKind.PlusToken)
      addends.push(node.left, node.right);
    else if (api.isMetaProperty(node) && node.keywordToken === api.SyntaxKind.NewKeyword)
      newTargets.add(functionAround(node)!);
    api.forEachChild(node, visit);
  };
  visit(code);
  return { accesses, parts, constructions, literals, calls, addends, newTargets };
}
